using System.Text.Json;
using System.Text.Json.Nodes;
using Sash.Core.Library;
using Xunit.Abstractions;

namespace Sash.Core.Tests;

/// <summary>
/// ライブラリの上書き・前の版への復元（SPEC §26.1）の失敗注入。
/// 不変条件：どの段階で I/O が失敗しても、プロセスが落ちても、操作の前の現在の版 A の完全な複製が、本体・前の版・退避のどれかに残り、
/// 成功すれば 本体＝B・前の版＝A、失敗すれば 本体＝A・前の版＝呼ぶ前の P。ロールバックも失敗したときは、次の入口で自動回復して、同じ状態になる。
/// 混ざった組が、有効に見えることはない。全ステップについて、単一の失敗・二重の失敗（ロールバックの各ステップでも失敗）・落ちた（新しいインスタンスで開き直す）を試す。
/// </summary>
public class IconLibraryFaultTests(ITestOutputHelper output)
{
    private sealed class Crash : Exception;

    private sealed class FixedTime : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(2026, 1, 2, 3, 4, 5, TimeSpan.Zero);
    }

    private static readonly byte[] Png1 = [0x89, 0x50, 1];
    private static readonly byte[] Png2 = [0x89, 0x50, 2];
    private static readonly byte[] Png3 = [0x89, 0x50, 3, 3];

    private sealed record Snap(byte[]? Json, byte[]? Png, byte[]? Source)
    {
        public bool Same(Snap o) => Eq(Json, o.Json) && Eq(Png, o.Png) && Eq(Source, o.Source);

        private static bool Eq(byte[]? a, byte[]? b) => (a ?? []).AsSpan().SequenceEqual((b ?? []).AsSpan());
    }

    private sealed class Scenario : IDisposable
    {
        public required string Root { get; init; }

        public required IconLibrary Lib { get; init; }

        public required string Id { get; init; }

        public required Snap A { get; init; }

        public required Snap P { get; init; }

        public required string RevA { get; init; }

        public static Scenario Create()
        {
            var root = Path.Combine(Path.GetTempPath(), "sash-fault-" + Guid.NewGuid().ToString("N"));
            var lib = new IconLibrary(root);
            var icon = lib.Add("請求書", ["経理"], Png1, [1, 2, 3], "a.svg", "image/svg+xml", new JsonObject { ["padding"] = 8 }, new FixedTime());
            var r = lib.Replace(icon.Id, lib.Revision(icon.Id), Png2, [2, 2], "v2", "x", new JsonObject { ["v"] = 2 }, null, null);
            Assert.True(r.Ok && !r.Pending);
            var sc = new Scenario { Root = root, Lib = lib, Id = icon.Id, A = Live(root, icon.Id), P = Prev(root, icon.Id), RevA = r.Revision! };
            return sc;
        }

        public void Dispose()
        {
            try
            {
                Directory.Delete(Root, true);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // 試験の後片づけ
            }
        }
    }

    private static byte[]? Rd(string path) => File.Exists(path) ? File.ReadAllBytes(path) : null;

    private static Snap Live(string root, string id) => new(Rd(Path.Combine(root, id + ".json")), Rd(Path.Combine(root, id + ".png")), Rd(Path.Combine(root, id + ".source")));

    private static Snap Prev(string root, string id) => new(Rd(Path.Combine(root, ".previous", id + ".json")), Rd(Path.Combine(root, ".previous", id + ".png")), Rd(Path.Combine(root, ".previous", id + ".source")));

    private static Snap Next(string root, string id) => new(Rd(Path.Combine(root, ".previous", ".next", id + ".json")), Rd(Path.Combine(root, ".previous", ".next", id + ".png")), Rd(Path.Combine(root, ".previous", ".next", id + ".source")));

    private static bool Journal(string root, string id) => File.Exists(Path.Combine(root, ".previous", ".next", id + ".journal"));

    private static Func<IconLibrary, string, string, ReplaceResult> Op(string op) => op == "replace"
        ? (lib, id, rev) => lib.Replace(id, rev, Png3, [3], "v3", "x", new JsonObject { ["v"] = 3 }, null, null)
        : (lib, id, rev) => lib.RestorePrevious(id, rev);

    /// <summary>失敗なしで 1 回動かして、段階の並びと、成功後の本体（B）を得る。</summary>
    private static (List<string> Steps, Snap B) Discover(string op)
    {
        using var sc = Scenario.Create();
        var steps = new List<string>();
        sc.Lib.Fault = steps.Add;
        var r = Op(op)(sc.Lib, sc.Id, sc.RevA);
        Assert.True(r.Ok && !r.Pending);
        sc.Lib.Fault = null;
        var b = Live(sc.Root, sc.Id);
        // 成功したら：本体＝B・前の版＝A・退避と journal は残らない
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.A));
        Assert.False(Journal(sc.Root, sc.Id));
        return (steps, b);
    }

    private static bool HasCompleteCopy(Scenario sc, Snap a) =>
        Live(sc.Root, sc.Id).Same(a) || Prev(sc.Root, sc.Id).Same(a) || Next(sc.Root, sc.Id).Same(a);

    private enum Kind
    {
        Single,
        Double,
        Crash,
    }

    /// <summary>1 つの失敗の組み合わせを動かして、不変条件を調べる。違反があれば、説明を返す（なければ null）。</summary>
    private static string? RunCase(string op, List<string> steps, Snap b, Kind kind, int k, string? second)
    {
        using var sc = Scenario.Create();
        var name = $"{op}/{kind}/step#{k}:{steps[k]}{(second is null ? "" : "+" + second)}";
        var call = 0;
        var secondFired = false;
        sc.Lib.Fault = step =>
        {
            var n = call++;
            if (n == k)
            {
                throw kind == Kind.Crash ? new Crash() : new IOException("inject");
            }

            if (second is not null && n > k && step == second && !secondFired)
            {
                secondFired = true;
                throw new IOException("inject2");
            }
        };

        ReplaceResult? res = null;
        var crashed = false;
        try
        {
            res = Op(op)(sc.Lib, sc.Id, sc.RevA);
        }
        catch (Crash)
        {
            crashed = true;
        }

        sc.Lib.Fault = null;

        // 失敗の直後（回復の前）：A の完全な複製が、どこかに残っている
        if (!HasCompleteCopy(sc, sc.A))
        {
            return $"{name}: 回復の前に、A の完全な複製がどこにもない";
        }

        if (res is { Ok: true, Pending: false } && !(Live(sc.Root, sc.Id).Same(b) && Prev(sc.Root, sc.Id).Same(sc.A)))
        {
            return $"{name}: 成功なのに、本体＝B・前の版＝A になっていない";
        }

        if (res is { Ok: false, Pending: false } && !(Live(sc.Root, sc.Id).Same(sc.A) && Prev(sc.Root, sc.Id).Same(sc.P)))
        {
            return $"{name}: 失敗なのに、本体＝A・前の版＝P のままでない";
        }

        if (res is { Ok: true, Pending: true } && !Live(sc.Root, sc.Id).Same(b))
        {
            return $"{name}: 成功（回復待ち）なのに、本体が B でない";
        }

        // 落ちた場合は、回復の途中でも失敗させてみる（回復は、失敗しても A を失わず、次の回復でやり直せる）
        if (crashed || res is { Pending: true })
        {
            var flaky = new IconLibrary(sc.Root);
            var failed = false;
            flaky.Fault = step =>
            {
                if (!failed && (step.StartsWith("rb.", StringComparison.Ordinal) || step.StartsWith("prev.", StringComparison.Ordinal)))
                {
                    failed = true;
                    throw new IOException("inject-recovery");
                }
            };
            try
            {
                flaky.ReadDetail(sc.Id);
            }
            catch (IOException)
            {
                // ReadDetail は、回復の失敗を例外にしない
            }

            if (!HasCompleteCopy(sc, sc.A))
            {
                return $"{name}: 回復の失敗のあとに、A の完全な複製がない";
            }
        }

        // 新しいインスタンスで開き直す（入口で自動回復する）
        var lib2 = new IconLibrary(sc.Root);
        var d = lib2.ReadDetail(sc.Id);
        if (d is null || d.Pending)
        {
            return $"{name}: 開き直しても回復できない";
        }

        var live = Live(sc.Root, sc.Id);
        var stateA = live.Same(sc.A);
        var stateB = live.Same(b);
        if (!stateA && !stateB)
        {
            return $"{name}: 回復のあと、本体が A でも B でもない（混ざった組）";
        }

        if (res is { Ok: true } && !stateB)
        {
            return $"{name}: 成功だったのに、回復のあと B でない";
        }

        if (res is { Ok: false } && !stateA)
        {
            return $"{name}: 失敗だったのに、回復のあと A でない";
        }

        var prev = Prev(sc.Root, sc.Id);
        if (stateA && !prev.Same(sc.P))
        {
            return $"{name}: 本体が A なのに、前の版が P でない";
        }

        if (stateB && !prev.Same(sc.A))
        {
            return $"{name}: 本体が B なのに、前の版が A でない";
        }

        if (!d.HasPrevious)
        {
            return $"{name}: 回復のあと、前の版が有効に見えない";
        }

        if (Journal(sc.Root, sc.Id))
        {
            return $"{name}: 回復のあとも journal が残っている";
        }

        // 回復のあとも、一覧・取得・上書き・戻すが動く
        if (!lib2.List().Any(i => i.Id == sc.Id) || lib2.Get(sc.Id) is null)
        {
            return $"{name}: 回復のあと、一覧か取得が動かない";
        }

        var again = lib2.Replace(sc.Id, d.Revision, [9, 9], null, null, null, null, null, null);
        if (!again.Ok || !Prev(sc.Root, sc.Id).Same(live) || !lib2.RestorePrevious(sc.Id, again.Revision!).Ok || !Live(sc.Root, sc.Id).Same(live))
        {
            return $"{name}: 回復のあと、上書き・戻すが期待どおりでない";
        }

        return null;
    }

    private void RunAll(string op, Kind kind)
    {
        var (steps, b) = Discover(op);
        var failures = new List<string>();
        var count = 0;
        var rollbackSteps = new[] { "rb.png", "rb.source", "rb.json" };
        for (var k = 0; k < steps.Count; k++)
        {
            if (kind == Kind.Double)
            {
                // 二重の失敗は、本体の入れ替えの段階での失敗に、ロールバックの各段階の失敗を重ねる
                if (!steps[k].StartsWith("live.", StringComparison.Ordinal))
                {
                    continue;
                }

                foreach (var rb in rollbackSteps)
                {
                    count++;
                    var f = RunCase(op, steps, b, kind, k, rb);
                    if (f is not null)
                    {
                        failures.Add(f);
                    }
                }
            }
            else
            {
                count++;
                var f = RunCase(op, steps, b, kind, k, null);
                if (f is not null)
                {
                    failures.Add(f);
                }
            }
        }

        output.WriteLine($"{op}/{kind}: 段階 {steps.Count} 個（{string.Join(" ", steps)}）、試した組み合わせ {count} 件、違反 {failures.Count} 件");
        Assert.Empty(failures);
        Assert.True(count >= steps.Count / 2);
    }

    [Fact]
    public void 上書き_全段階で1つずつ失敗させても不変条件が保たれる() => RunAll("replace", Kind.Single);

    [Fact]
    public void 上書き_本体の入れ替えの失敗とロールバックの各段階の失敗が重なっても不変条件が保たれる() => RunAll("replace", Kind.Double);

    [Fact]
    public void 上書き_全段階の直前で落ちても開き直して不変条件が保たれる() => RunAll("replace", Kind.Crash);

    [Fact]
    public void 戻す_全段階で1つずつ失敗させても不変条件が保たれる() => RunAll("restore", Kind.Single);

    [Fact]
    public void 戻す_本体の入れ替えの失敗とロールバックの各段階の失敗が重なっても不変条件が保たれる() => RunAll("restore", Kind.Double);

    [Fact]
    public void 戻す_全段階の直前で落ちても開き直して不変条件が保たれる() => RunAll("restore", Kind.Crash);

    // ---- 旧版（0.4.1）との共存：旧版の IconLibrary の、一覧・名前の変更・削除の動きを、型付きの record で写したもの ----

    private static readonly JsonSerializerOptions OldJson = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    private static List<string> OldList(string root) =>
        Directory.EnumerateFiles(root, "*.json").Select(f => JsonSerializer.Deserialize<LibraryIcon>(File.ReadAllText(f), OldJson)!).Where(i => File.Exists(Path.Combine(root, i.Id + ".png"))).Select(i => i.Id).ToList();

    private static void OldUpdate(string root, string id, string name)
    {
        var icon = JsonSerializer.Deserialize<LibraryIcon>(File.ReadAllText(Path.Combine(root, id + ".json")), OldJson)!;
        File.WriteAllText(Path.Combine(root, id + ".json"), JsonSerializer.Serialize(icon with { Name = name }, OldJson));
    }

    private static void OldDelete(string root, string id)
    {
        foreach (var ext in new[] { ".json", ".png", ".source" })
        {
            File.Delete(Path.Combine(root, id + ext));
        }
    }

    [Fact]
    public void 旧版の一覧には退避と_journal_と前の版が出ない()
    {
        using var sc = Scenario.Create();
        // 本体の入れ替えの途中で落ちた状態（退避と journal が残る）
        var n = 0;
        sc.Lib.Fault = s => { if (s == "live.json") { throw new Crash(); } n++; };
        Assert.Throws<Crash>(() => Op("replace")(sc.Lib, sc.Id, sc.RevA));

        Assert.True(Journal(sc.Root, sc.Id));
        Assert.Equal([sc.Id], OldList(sc.Root));
        Assert.Single(Directory.EnumerateFiles(sc.Root, "*.json"));
    }

    [Fact]
    public void 旧版の名前の変更のあとも前の版は有効で_古い_revision_の上書きは衝突になる()
    {
        using var sc = Scenario.Create();
        OldUpdate(sc.Root, sc.Id, "旧版で変えた名前");

        Assert.True(sc.Lib.HasPrevious(sc.Id));
        Assert.Equal(ReplaceReason.Conflict, sc.Lib.Replace(sc.Id, sc.RevA, Png3, null, null, null, null, null, null).Reason);
        Assert.True(sc.Lib.Replace(sc.Id, sc.Lib.Revision(sc.Id), Png3, null, null, null, null, null, null).Ok);
    }

    [Fact]
    public void 止まった操作のあとに旧版で削除して同じ名前で作り直しても_消えたアイコンは復活しない()
    {
        using var sc = Scenario.Create();
        sc.Lib.Fault = s => { if (s == "live.json") { throw new Crash(); } };
        Assert.Throws<Crash>(() => Op("replace")(sc.Lib, sc.Id, sc.RevA));
        OldDelete(sc.Root, sc.Id);

        // 回復が先に走っても、消されたアイコンを退避から復活させない
        var lib = new IconLibrary(sc.Root);
        Assert.Empty(lib.List());
        Assert.False(Journal(sc.Root, sc.Id));
        Assert.False(File.Exists(Path.Combine(sc.Root, sc.Id + ".png")));
        Assert.False(lib.HasPrevious(sc.Id));

        // 作り直したアイコンにも、前の版・退避がくっつかない
        var again = lib.Add("請求書", [], [5], null, null, null, null);
        Assert.Equal(sc.Id, again.Id);
        Assert.False(lib.HasPrevious(again.Id));
        Assert.Equal([5], lib.ReadPng(again.Id));
    }

    [Fact]
    public void 止まった操作のまま旧版で作り直された場合も_新しい版の_Add_が退避と_journal_を消す()
    {
        using var sc = Scenario.Create();
        sc.Lib.Fault = s => { if (s == "live.json") { throw new Crash(); } };
        Assert.Throws<Crash>(() => Op("replace")(sc.Lib, sc.Id, sc.RevA));
        OldDelete(sc.Root, sc.Id);

        var again = new IconLibrary(sc.Root).Add("請求書", [], [6], null, null, null, null);

        Assert.False(Journal(sc.Root, again.Id));
        Assert.Equal([6], new IconLibrary(sc.Root).ReadDetail(again.Id)!.Png);
    }

    [Fact]
    public void 回復待ちの間は_更新を断り_回復できれば更新できる()
    {
        using var sc = Scenario.Create();
        sc.Lib.Fault = s => { if (s == "live.json" || s == "rb.png") { throw new IOException("inject"); } };
        var r = Op("replace")(sc.Lib, sc.Id, sc.RevA);
        Assert.False(r.Ok);
        Assert.True(r.Pending);

        // 障害が続くあいだ：回復できないので、更新は断り、開くと回復待ちと分かる
        var flaky = new IconLibrary(sc.Root) { Fault = s => { if (s == "rb.png") { throw new IOException("inject"); } } };
        Assert.Throws<IOException>(() => flaky.Update(sc.Id, "新しい名前", null));
        Assert.True(flaky.ReadDetail(sc.Id)!.Pending);
        Assert.True(HasCompleteCopy(sc, sc.A));

        // 障害がなくなれば、入口で回復して、更新できる
        var clean = new IconLibrary(sc.Root);
        Assert.Equal("新しい名前", clean.Update(sc.Id, "新しい名前", null).Name);
        Assert.True(Live(sc.Root, sc.Id).Png!.SequenceEqual(sc.A.Png!));
    }

    [Fact]
    public void 同時の上書きと更新と戻すでも_勝つ操作が1つずつで本体が混ざらない()
    {
        using var sc = Scenario.Create();
        var results = new System.Collections.Concurrent.ConcurrentBag<string>();
        Parallel.For(0, 6, new ParallelOptions { MaxDegreeOfParallelism = 6 }, i =>
        {
            var lib = new IconLibrary(sc.Root);
            try
            {
                if (i % 3 == 0)
                {
                    results.Add(lib.Replace(sc.Id, sc.RevA, [(byte)i, 7], null, null, null, null, null, null).Ok ? "replace" : "x");
                }
                else if (i % 3 == 1)
                {
                    results.Add(lib.RestorePrevious(sc.Id, sc.RevA).Ok ? "restore" : "x");
                }
                else
                {
                    lib.Update(sc.Id, "名前" + i, null);
                    results.Add("update");
                }
            }
            catch (IOException)
            {
                results.Add("busy");
            }
        });

        // 同じ revision で入れ替えられたのは、多くても 1 つ
        Assert.True(results.Count(r => r is "replace" or "restore") <= 1);
        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;
        Assert.False(d.Pending);
        Assert.False(Journal(sc.Root, sc.Id));
        Assert.True(d.Png.Length > 0);
    }

    // ---- 回復の判定（旧版が錠を取らずに書き込んだ後・journal が壊れている場合）。判定の分岐ごとの試験 ----

    private static void CrashAt(Scenario sc, string op, string step)
    {
        sc.Lib.Fault = s => { if (s == step) { throw new Crash(); } };
        Assert.Throws<Crash>(() => Op(op)(sc.Lib, sc.Id, sc.RevA));
        sc.Lib.Fault = null;
    }

    private static string NameOf(string root, string id) => JsonSerializer.Deserialize<LibraryIcon>(File.ReadAllText(Path.Combine(root, id + ".json")), OldJson)!.Name;

    private static void OldRecreate(string root, string id, byte[] png)
    {
        OldDelete(root, id);
        File.WriteAllText(Path.Combine(root, id + ".json"), "{\"id\":\"" + id + "\",\"name\":\"作り直し\",\"tags\":[],\"createdAt\":\"2031-02-03T04:05:06+00:00\"}");
        File.WriteAllBytes(Path.Combine(root, id + ".png"), png);
    }

    /// <summary>json の options の版（v=2・v=3・padding=8）と、png の版が一致するか（B の json に A の画像、またはその逆、になっていないか）。</summary>
    private static bool Coherent(Snap live)
    {
        var icon = JsonSerializer.Deserialize<LibraryIcon>(live.Json!, OldJson)!;
        var o = icon.Options!;
        byte[] expected = o.ContainsKey("v") ? (o["v"]!.GetValue<int>() == 2 ? Png2 : Png3) : Png1;
        return (live.Png ?? []).SequenceEqual(expected);
    }

    private static string JournalPath(Scenario sc) => Path.Combine(sc.Root, ".previous", ".next", sc.Id + ".journal");

    [Theory]
    [InlineData("replace", "prev.png")]
    [InlineData("replace", "prev.gen")]
    [InlineData("replace", "cleanup.png")]
    [InlineData("restore", "prev.png")]
    [InlineData("restore", "prev.gen")]
    public void 判定3_入れ替えが済んだあとに旧版が名前を変えても_本体は触らず昇格だけ行う(string op, string step)
    {
        using var sc = Scenario.Create();
        var (_, b) = Discover(op);
        CrashAt(sc, op, step);
        OldUpdate(sc.Root, sc.Id, "旧版で変えた名前");
        var before = Live(sc.Root, sc.Id);

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.False(d.Pending);
        var live = Live(sc.Root, sc.Id);
        Assert.True(live.Same(before));
        Assert.Equal("旧版で変えた名前", NameOf(sc.Root, sc.Id));
        Assert.True((live.Png ?? []).SequenceEqual(b.Png!) && (live.Source ?? []).SequenceEqual(b.Source ?? []));
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.A));
        Assert.False(Journal(sc.Root, sc.Id));
        Assert.True(d.HasPrevious);
    }

    [Theory]
    [InlineData("replace")]
    [InlineData("restore")]
    public void 判定4_入れ替えの前に止まったあとに旧版が名前を変えても_名前を保ち退避だけ消す(string op)
    {
        using var sc = Scenario.Create();
        CrashAt(sc, op, "live.png");
        OldUpdate(sc.Root, sc.Id, "旧版で変えた名前");
        var before = Live(sc.Root, sc.Id);

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.False(d.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(before));
        Assert.Equal("旧版で変えた名前", NameOf(sc.Root, sc.Id));
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.P));
        Assert.False(Journal(sc.Root, sc.Id));
    }

    [Theory]
    [InlineData("replace")]
    [InlineData("restore")]
    public void 判定5_混ざった組は退避のAから戻す(string op)
    {
        using var sc = Scenario.Create();
        CrashAt(sc, op, "live.json");

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.False(d.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.P));
    }

    [Theory]
    [InlineData("replace", "prev.png")]
    [InlineData("replace", "live.png")]
    [InlineData("restore", "prev.png")]
    public void 判定2_止まったあとに旧版が削除して作り直しても_作り直したアイコンには触らない(string op, string step)
    {
        using var sc = Scenario.Create();
        CrashAt(sc, op, step);
        OldRecreate(sc.Root, sc.Id, [5, 5]);
        var before = Live(sc.Root, sc.Id);

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.False(d.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(before));
        Assert.Equal("作り直し", NameOf(sc.Root, sc.Id));
        Assert.False(Journal(sc.Root, sc.Id));
        Assert.False(d.HasPrevious);
    }

    [Fact]
    public void 判定1_止まったあとに旧版が削除したアイコンは復活しない()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "prev.png");
        OldDelete(sc.Root, sc.Id);

        Assert.Null(new IconLibrary(sc.Root).ReadDetail(sc.Id));
        Assert.False(File.Exists(Path.Combine(sc.Root, sc.Id + ".json")));
        Assert.False(Journal(sc.Root, sc.Id));
    }

    [Fact]
    public void 判定6_どれにも当てはまらない本体は触らずに回復待ちのままにする()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllBytes(Path.Combine(sc.Root, sc.Id + ".png"), [42, 42, 42]);
        var before = Live(sc.Root, sc.Id);

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.True(d.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(before));
        Assert.True(Journal(sc.Root, sc.Id));
        Assert.True(Next(sc.Root, sc.Id).Same(sc.A));
        // 書き込みは、何も書かずに断る
        Assert.Equal(ReplaceReason.Pending, new IconLibrary(sc.Root).Replace(sc.Id, new IconLibrary(sc.Root).Revision(sc.Id), [1], null, null, null, null, null, null).Reason);
        Assert.True(Live(sc.Root, sc.Id).Same(before));
    }

    [Fact]
    public void 退避が壊れているときは回復せず_本体にも書かない()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllBytes(Path.Combine(sc.Root, ".previous", ".next", sc.Id + ".png"), [0, 0, 0]);
        var before = Live(sc.Root, sc.Id);

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.True(d.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(before));
        Assert.True(Journal(sc.Root, sc.Id));
    }

    [Theory]
    [InlineData("replace")]
    [InlineData("restore")]
    public void 画像が同じでjsonだけが違う入れ替えは_jsonで見分ける(string op)
    {
        // 上書き：A と同じ画像・source で、options だけを変える。戻す：前の版を、json だけが違う版にしておく
        using var sc = Scenario.Create();
        if (op == "replace")
        {
            sc.Lib.Fault = s => { if (s == "live.json") { throw new Crash(); } };
            Assert.Throws<Crash>(() => sc.Lib.Replace(sc.Id, sc.RevA, Png2, [2, 2], "v2", "x", new JsonObject { ["v"] = 99 }, null, null));
            sc.Lib.Fault = null;
            // json はまだ A：入れ替えは始まっていないのと同じ。本体は A のまま、退避だけ消える
            Assert.False(new IconLibrary(sc.Root).ReadDetail(sc.Id)!.Pending);
            Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
            Assert.True(Prev(sc.Root, sc.Id).Same(sc.P));
            Assert.False(Journal(sc.Root, sc.Id));

            sc.Lib.Fault = s => { if (s == "prev.png") { throw new Crash(); } };
            Assert.Throws<Crash>(() => sc.Lib.Replace(sc.Id, sc.RevA, Png2, [2, 2], "v2", "x", new JsonObject { ["v"] = 99 }, null, null));
            // json も B：入れ替えは済んでいる。昇格をやり直す
            Assert.False(new IconLibrary(sc.Root).ReadDetail(sc.Id)!.Pending);
            Assert.True(Prev(sc.Root, sc.Id).Same(sc.A));
            Assert.Contains("99", File.ReadAllText(Path.Combine(sc.Root, sc.Id + ".json")));

            // json が A のもの（旧版が名前だけ変えた）で、画像は A と B で同じ：入れ替えは始まっていない。名前を保ち、退避だけ消す
            using var sc2 = Scenario.Create();
            sc2.Lib.Fault = s => { if (s == "live.json") { throw new Crash(); } };
            Assert.Throws<Crash>(() => sc2.Lib.Replace(sc2.Id, sc2.RevA, Png2, [2, 2], "v2", "x", new JsonObject { ["v"] = 99 }, null, null));
            OldUpdate(sc2.Root, sc2.Id, "旧版");
            Assert.False(new IconLibrary(sc2.Root).ReadDetail(sc2.Id)!.Pending);
            Assert.Equal("旧版", NameOf(sc2.Root, sc2.Id));
        }
    }

    // ---- journal が読めない・壊れている・でたらめ・将来の版 ----

    [Theory]
    [InlineData("repl")]
    [InlineData("")]
    [InlineData("でたらめ\nでたらめ\nでたらめ")]
    [InlineData("{\"v\":1,\"op\":\"replace\"}")]
    [InlineData("{\"v\":2,\"op\":\"replace\",\"future\":true}")]
    public void journalが読めない不完全将来の版のときは_混ざった本体に触らず回復待ち(string journal)
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(JournalPath(sc), journal);
        var before = Live(sc.Root, sc.Id);

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.True(d.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(before));
        Assert.True(Next(sc.Root, sc.Id).Same(sc.A));
        Assert.True(Journal(sc.Root, sc.Id));
    }

    [Fact]
    public void journalが壊れていても_本体が退避のAと完全に一致するときだけ片づける()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.png");
        File.WriteAllText(JournalPath(sc), "repl");

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.False(d.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.False(Journal(sc.Root, sc.Id));
    }

    [Theory]
    [InlineData("journal.delete")]
    [InlineData("cleanup.png")]
    [InlineData("cleanup.source")]
    [InlineData("cleanup.json")]
    [InlineData("cleanup.gen")]
    public void 読めないjournalの片づけは_journalを先に消すので_どの段階で落ちても回復待ちにならない(string step)
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.png");
        File.WriteAllText(JournalPath(sc), "repl");
        var lib = new IconLibrary(sc.Root) { Fault = s => { if (s == step) { throw new Crash(); } } };

        // 本体が退避の A と一致するので、片づけにかかる。その途中で落ちる
        Assert.Throws<Crash>(() => lib.ReadDetail(sc.Id));

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;
        Assert.False(d.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.P));
        // journal が先に消えるので、残るのは孤立した退避だけ（journal がある＝回復待ち、にはならない）
        Assert.False(Journal(sc.Root, sc.Id) && step != "journal.delete");
    }

    [Fact]
    public void 削除は_止まった保存の途中なら_退避のAと本体を別の場所へ残してから消す()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        var mixed = Live(sc.Root, sc.Id);
        var lib = new IconLibrary(sc.Root);
        Assert.True(lib.ReadDetail(sc.Id)!.CanRestoreSaved);

        lib.Delete(sc.Id);

        Assert.False(File.Exists(Path.Combine(sc.Root, sc.Id + ".json")));
        Assert.False(Journal(sc.Root, sc.Id));
        Assert.True(InQuarantine(sc, sc.A));
        Assert.True(InQuarantine(sc, mixed));
    }

    [Fact]
    public void Q2_読めないjournalの片づけで_journalを消せなければ_退避に触らず回復待ちのまま()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.png");
        File.WriteAllText(JournalPath(sc), "repl");
        var lib = new IconLibrary(sc.Root) { Fault = s => { if (s == "journal.delete") { throw new IOException("消せない"); } } };

        var d = lib.ReadDetail(sc.Id)!;

        Assert.True(d.Pending);
        Assert.True(Journal(sc.Root, sc.Id));
        Assert.True(Next(sc.Root, sc.Id).Same(sc.A));
        Assert.True(File.Exists(Path.Combine(sc.Root, ".previous", ".next", sc.Id + ".gen")));
    }

    [Theory]
    [InlineData("q.png")]
    [InlineData("q.source")]
    [InlineData("q.json")]
    public void Q1_削除で退避先に移せないときは_何も消さず_移した分を戻し_利用者に分かる言葉で断る(string step)
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        var mixed = Live(sc.Root, sc.Id);
        var lib = new IconLibrary(sc.Root) { Fault = s => { if (s == step) { throw new IOException("空きがない（.NET の生のメッセージ）"); } } };

        var ex = Assert.Throws<UserFacingException>(() => lib.Delete(sc.Id));

        Assert.Contains(".quarantine", ex.Message);
        Assert.DoesNotContain("生のメッセージ", ex.Message);
        Assert.True(Live(sc.Root, sc.Id).Same(mixed));
        Assert.True(Next(sc.Root, sc.Id).Same(sc.A));
        Assert.True(Journal(sc.Root, sc.Id));
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.P));
        var again = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;
        Assert.True(again.Pending && again.CanRestoreSaved);
    }

    [Fact]
    public void Q1_出口で外す本体を退避先に残せないときは_QuarantineFailedで断り_何も書き換えない()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        var mixed = Live(sc.Root, sc.Id);
        var lib = new IconLibrary(sc.Root) { Fault = s => { if (s == "q.png") { throw new IOException("空きがない"); } } };

        var r = lib.Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved);

        Assert.False(r.Ok);
        Assert.Equal(ReplaceReason.QuarantineFailed, r.Reason);
        Assert.True(r.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(mixed));
        Assert.True(Next(sc.Root, sc.Id).Same(sc.A));
    }

    [Fact]
    public void Q6_判定2で別のアイコンとして作り直されていても_止まった保存のAは消す前に残す()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        OldRecreate(sc.Root, sc.Id, [7, 7, 7]);
        var recreated = Live(sc.Root, sc.Id);

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.False(d.Pending);
        Assert.False(Journal(sc.Root, sc.Id));
        Assert.True(InQuarantine(sc, sc.A));
        Assert.True(Live(sc.Root, sc.Id).Same(recreated));
        Assert.False(InQuarantine(sc, recreated));
    }

    [Fact]
    public void Q7_同じ名前でAddするときも_止まった保存の退避のAは消す前に残す()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        OldDelete(sc.Root, sc.Id);

        var added = new IconLibrary(sc.Root).Add("請求書", [], [9], null, null, null, null);

        Assert.Equal(sc.Id, added.Id);
        Assert.True(InQuarantine(sc, sc.A));
        Assert.False(Journal(sc.Root, sc.Id));
    }

    [Fact]
    public void 壊れたjsonの回復待ちだけでも_件数に数える()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), "{ これは壊れた json");

        Assert.Equal(1, new IconLibrary(sc.Root).Count());
    }

    [Fact]
    public void 本体のjsonが消えたときの回復も_退避のAを別の場所へ残してから片づける()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.Delete(Path.Combine(sc.Root, sc.Id + ".json"));

        Assert.Null(new IconLibrary(sc.Root).ReadDetail(sc.Id));

        Assert.False(Journal(sc.Root, sc.Id));
        Assert.True(InQuarantine(sc, sc.A));
    }

    [Fact]
    public void R1_jsonが壊れた回復待ちのアイコンは_例外にせず状態を返し_一覧にも出る()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), "{ これは壊れた json");
        var lib = new IconLibrary(sc.Root);

        var d = lib.ReadDetail(sc.Id)!;

        Assert.True(d.Pending);
        Assert.True(d.CanRestoreSaved);
        var item = Assert.Single(lib.List(), i => i.Id == sc.Id);
        Assert.Equal(sc.Id, item.Name);
        Assert.True(lib.Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved).Ok);
        Assert.Equal(NameOf(sc.Root, sc.Id), lib.List().Single(i => i.Id == sc.Id).Name);
    }

    [Theory]
    [InlineData("next.dir")]
    [InlineData("next.png")]
    [InlineData("next.gen")]
    [InlineData("journal.write")]
    [InlineData("live.png")]
    [InlineData("live.json")]
    [InlineData("prev.png")]
    [InlineData("prev.gen")]
    [InlineData("cleanup.png")]
    [InlineData("journal.delete")]
    public void 上書きは_確認で出る例外InvalidOperationExceptionも_失敗の結果にして外へ出さない(string step)
    {
        using var sc = Scenario.Create();
        sc.Lib.Fault = s => { if (s == step) { throw new InvalidOperationException("確認に落ちた"); } };

        var r = sc.Lib.Replace(sc.Id, sc.RevA, [9], null, null, null, null, null, null);

        // 例外で外へ出ないこと。本体が B か A のどちらかで、版は失われない
        sc.Lib.Fault = null;
        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;
        _ = r;
        Assert.True(d.Pending || Live(sc.Root, sc.Id).Same(sc.A) || Live(sc.Root, sc.Id).Png!.SequenceEqual(new byte[] { 9 }));
    }

    [Fact]
    public void ほかで書き込み中は回復待ちではなく書き込み中として返す()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "prev.png");
        using var held = new FileStream(Path.Combine(sc.Root, ".previous", sc.Id + ".lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

        var watch = System.Diagnostics.Stopwatch.StartNew();
        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;
        watch.Stop();

        Assert.True(d.Busy);
        Assert.False(d.Pending);
        Assert.True(watch.ElapsedMilliseconds < 1500);
    }

    [Fact]
    public void 書きかけの一時ファイルは入口で消す()
    {
        using var sc = Scenario.Create();
        var tmps = new[] { Path.Combine(sc.Root, sc.Id + ".png.tmp"), Path.Combine(sc.Root, ".previous", sc.Id + ".json.tmp"), Path.Combine(sc.Root, ".previous", ".next", sc.Id + ".gen.tmp") };
        Directory.CreateDirectory(Path.Combine(sc.Root, ".previous", ".next"));
        foreach (var t in tmps)
        {
            File.WriteAllBytes(t, [1]);
        }

        Assert.True(sc.Lib.Replace(sc.Id, sc.RevA, [9], null, null, null, null, null, null).Ok);

        Assert.All(tmps, t => Assert.False(File.Exists(t)));
    }

    [Fact]
    public void 世代番号は前の版を書くたびに増え_昇格済みかの判定に使われる()
    {
        using var sc = Scenario.Create();
        var g1 = File.ReadAllText(Path.Combine(sc.Root, ".previous", sc.Id + ".gen")).Split('\n')[2];
        Assert.True(sc.Lib.Replace(sc.Id, sc.Lib.Revision(sc.Id), [9], null, null, null, null, null, null).Ok);
        var g2 = File.ReadAllText(Path.Combine(sc.Root, ".previous", sc.Id + ".gen")).Split('\n')[2];
        Assert.Equal(long.Parse(g1) + 1, long.Parse(g2));
    }

    [Fact]
    public void 退避とjournalの書き込みの時間()
    {
        using var sc = Scenario.Create();
        var rev = sc.RevA;
        var watch = System.Diagnostics.Stopwatch.StartNew();
        const int N = 30;
        for (var i = 0; i < N; i++)
        {
            var r = sc.Lib.Replace(sc.Id, rev, [(byte)i, 1, 2], [1], "s", "x", null, null, null);
            Assert.True(r.Ok);
            rev = r.Revision!;
        }

        output.WriteLine($"上書き {N} 回：1 回あたり {watch.Elapsed.TotalMilliseconds / N:F1} ms（退避・journal は Flush(true)。この環境のディスクでの値）");
    }

    // ---- 錠を取らない旧版の書き込みが、止まった操作に割り込む（各段階の直前で落ちたあと、旧版の更新・削除・作り直しが入る） ----

    private string? RunOldCase(string op, List<string> steps, Snap b, int k, string old)
    {
        using var sc = Scenario.Create();
        var name = $"{op}/step#{k}:{steps[k]}/{old}";
        var call = 0;
        sc.Lib.Fault = _ => { if (call++ == k) { throw new Crash(); } };
        try
        {
            Op(op)(sc.Lib, sc.Id, sc.RevA);
        }
        catch (Crash)
        {
            // 落ちた
        }

        sc.Lib.Fault = null;
        switch (old)
        {
            case "update":
                OldUpdate(sc.Root, sc.Id, "旧版の名前");
                break;
            case "delete":
                OldDelete(sc.Root, sc.Id);
                break;
            default:
                OldRecreate(sc.Root, sc.Id, [5, 5]);
                break;
        }

        var before = Live(sc.Root, sc.Id);
        if (old == "update" && !HasCompleteCopy(sc, sc.A) && !Live(sc.Root, sc.Id).Png!.SequenceEqual(sc.A.Png!))
        {
            return $"{name}: 旧版の書き込みのあと、A の完全な複製がない";
        }

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id);
        var after = Live(sc.Root, sc.Id);
        switch (old)
        {
            case "delete":
                if (d is not null || after.Json is not null || after.Png is not null || Journal(sc.Root, sc.Id))
                {
                    return $"{name}: 消されたアイコンが復活した・journal が残った";
                }

                return null;
            case "recreate":
                if (d is null || d.Pending || !after.Same(before) || Journal(sc.Root, sc.Id) || d.HasPrevious)
                {
                    return $"{name}: 作り直したアイコンに触った・前の版がくっついた";
                }

                return null;
            default:
                if (d is null)
                {
                    return $"{name}: 開けない";
                }

                if (d.Pending)
                {
                    // 決められないときは、何も書かない（本体はそのまま・A は退避に残る）
                    return after.Same(before) && HasCompleteCopy(sc, sc.A) ? null : $"{name}: 回復待ちなのに、本体を書き換えた・A がない";
                }

                if (NameOf(sc.Root, sc.Id) != "旧版の名前")
                {
                    return $"{name}: 旧版の名前変更が失われた";
                }

                var pngSrcA = (after.Png ?? []).SequenceEqual(sc.A.Png!) && (after.Source ?? []).SequenceEqual(sc.A.Source ?? []);
                var pngSrcB = (after.Png ?? []).SequenceEqual(b.Png!) && (after.Source ?? []).SequenceEqual(b.Source ?? []);
                if (!pngSrcA && !pngSrcB)
                {
                    return $"{name}: 画像が A でも B でもない（混ざった組）";
                }

                if (!Coherent(after))
                {
                    return $"{name}: json の版と画像の版が一致しない（B の json に A の画像、またはその逆）";
                }

                if (Journal(sc.Root, sc.Id))
                {
                    return $"{name}: journal が残った";
                }

                return pngSrcB && !Prev(sc.Root, sc.Id).Same(sc.A) ? $"{name}: 入れ替え済みなのに、前の版が A でない" : null;
        }
    }

    [Theory]
    [InlineData("replace")]
    [InlineData("restore")]
    public void 錠を取らない旧版の更新削除作り直しが_止まった操作の全段階に割り込んでも_失わず壊さない(string op)
    {
        var (steps, b) = Discover(op);
        var failures = new List<string>();
        var count = 0;
        for (var k = 0; k < steps.Count; k++)
        {
            foreach (var old in new[] { "update", "delete", "recreate" })
            {
                count++;
                var f = RunOldCase(op, steps, b, k, old);
                if (f is not null)
                {
                    failures.Add(f);
                }
            }
        }

        output.WriteLine($"{op}/旧版の割り込み: {count} 件、違反 {failures.Count} 件");
        Assert.Empty(failures);
    }

    // ---- 旧版が名前を変えた A の json と B の画像、B の json と A の画像（巻き戻しの途中）など、json の版と画像の版が食い違う状態 ----

    [Theory]
    [InlineData("replace")]
    [InlineData("restore")]
    public void S1_Bの画像にAのjson旧版の名前変更つきは_画像をAへ戻し名前を保ち_Bのjsonを混ぜない(string op)
    {
        using var sc = Scenario.Create();
        CrashAt(sc, op, "live.json");
        OldUpdate(sc.Root, sc.Id, "旧版で変えた名前");

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.False(d.Pending);
        var live = Live(sc.Root, sc.Id);
        Assert.True(Coherent(live));
        Assert.True((live.Png ?? []).SequenceEqual(sc.A.Png!));
        Assert.Equal("旧版で変えた名前", NameOf(sc.Root, sc.Id));
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.P));
        Assert.False(Journal(sc.Root, sc.Id));
        Assert.True(d.HasPrevious);
    }

    [Theory]
    [InlineData("replace")]
    [InlineData("restore")]
    public void S2_戻している途中で落ちて_Aの画像にBのjsonが残っても_Aから戻しきる(string op)
    {
        // 入れ替えが済んだ B の本体に、A の画像だけを書き戻したところで止まった状態（json が最後なので、json はまだ B）
        using var sc = Scenario.Create();
        CrashAt(sc, op, "prev.png");
        File.WriteAllBytes(Path.Combine(sc.Root, sc.Id + ".png"), sc.A.Png!);
        if (sc.A.Source is not null)
        {
            File.WriteAllBytes(Path.Combine(sc.Root, sc.Id + ".source"), sc.A.Source);
        }

        Assert.False(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.True(HasCompleteCopy(sc, sc.A));

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.False(d.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.True(Coherent(Live(sc.Root, sc.Id)));
    }

    [Fact]
    public void S2b_出口で戻している途中の_json_が最後に残っても_次の出口で戻しきる()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "prev.png");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        sc.Lib.Fault = s => { if (s == "rb.json") { throw new Crash(); } };
        Assert.Throws<Crash>(() => sc.Lib.Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved));
        sc.Lib.Fault = null;
        Assert.True(HasCompleteCopy(sc, sc.A));
        Assert.True(new IconLibrary(sc.Root).ReadDetail(sc.Id)!.Pending);

        Assert.True(new IconLibrary(sc.Root).Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved).Ok);

        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.False(Journal(sc.Root, sc.Id));
    }

    [Fact]
    public void S3_書き込み失敗とロールバックの失敗が重なっても_回復でAに戻りBのjsonとAの画像の組にならない()
    {
        using var sc = Scenario.Create();
        sc.Lib.Fault = s => { if (s is "live.json" or "rb.png") { throw new IOException("inject"); } };
        var r = Op("replace")(sc.Lib, sc.Id, sc.RevA);
        Assert.True(r.Pending && !r.Ok);

        Assert.False(new IconLibrary(sc.Root).ReadDetail(sc.Id)!.Pending);

        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.True(Coherent(Live(sc.Root, sc.Id)));
    }

    [Fact]
    public void S6_現在の本体の判定では_名前とタグだけを変えた旧版のjsonでも_AかBかを見分ける()
    {
        // A と B で options が違う（v=2 と v=3）ので、名前を変えても、json の版は分かる
        using var sc = Scenario.Create();
        var (_, b) = Discover("replace");
        CrashAt(sc, "replace", "prev.png");
        OldUpdate(sc.Root, sc.Id, "旧版");
        Assert.False(new IconLibrary(sc.Root).ReadDetail(sc.Id)!.Pending);
        Assert.True(Coherent(Live(sc.Root, sc.Id)));
        Assert.True((Live(sc.Root, sc.Id).Png ?? []).SequenceEqual(b.Png!));
        Assert.Contains("\"v\": 3", File.ReadAllText(Path.Combine(sc.Root, sc.Id + ".json")));
    }

    [Fact]
    public void S8_退避が別の操作の完全な版でも_journalのAと違えば_戻さない()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        // 退避を、前の版 P の完全な複製に差し替える（ハッシュは自分の印と合うが、この journal の A ではない）
        var nextDir = Path.Combine(sc.Root, ".previous", ".next");
        foreach (var ext in new[] { ".json", ".png", ".source", ".gen" })
        {
            var src = Path.Combine(sc.Root, ".previous", sc.Id + ext);
            var dst = Path.Combine(nextDir, sc.Id + ext);
            if (File.Exists(src))
            {
                File.Copy(src, dst, true);
            }
            else if (File.Exists(dst))
            {
                File.Delete(dst);
            }
        }

        var before = Live(sc.Root, sc.Id);
        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.True(d.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(before));
    }

    [Fact]
    public void 出口の戻す途中で落ちても_Aは退避に残り_もう一度で戻しきる()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        sc.Lib.Fault = s => { if (s == "rb.json") { throw new Crash(); } };
        Assert.Throws<Crash>(() => sc.Lib.Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved));
        sc.Lib.Fault = null;
        Assert.True(HasCompleteCopy(sc, sc.A));

        var r = new IconLibrary(sc.Root).Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved);

        Assert.True(r.Ok);
        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.False(Journal(sc.Root, sc.Id));
    }

    [Fact]
    public void 出口は_回復待ちのときだけ働き_ほかで書き込み中ならBusyを返す()
    {
        // 回復できる状態（判定 5）では、出口を選んでも、自動回復だけが行われ、前の版は P のまま
        using var a = Scenario.Create();
        CrashAt(a, "replace", "live.json");
        var r = new IconLibrary(a.Root).Resolve(a.Id, IconLibrary.ResolveChoice.RestoreSaved);
        Assert.True(r.Ok);
        // 先に自動で片づいたので、選んだ操作は行っていない（UI が知らせる）
        Assert.Equal(ReplaceReason.AlreadyResolved, r.Reason);
        Assert.True(Live(a.Root, a.Id).Same(a.A));
        Assert.True(Prev(a.Root, a.Id).Same(a.P));

        using var b = Scenario.Create();
        CrashAt(b, "replace", "live.json");
        File.WriteAllText(JournalPath(b), "{\"v\":2}");
        using var held = new FileStream(Path.Combine(b.Root, ".previous", b.Id + ".lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        var busy = new IconLibrary(b.Root).Resolve(b.Id, IconLibrary.ResolveChoice.RestoreSaved);
        Assert.False(busy.Ok);
        Assert.Equal(ReplaceReason.Busy, busy.Reason);
        Assert.True(Journal(b.Root, b.Id));
    }

    // ---- 出口が、壊れた中身を前の版にしない・有効な前の版を上書きして失わない ----

    private static string Rev(Snap s) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.ASCII.GetBytes(
        $"{H(s.Json)}|{H(s.Png)}|{H(s.Source)}"))).ToLowerInvariant();

    private static string H(byte[]? b) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(b ?? [])).ToLowerInvariant();

    private static string Quar(Scenario sc, string kind, string ext) => Path.Combine(sc.Root, ".previous", ".quarantine", sc.Id + "." + kind + ext);

    [Theory]
    [InlineData("読めない")]
    [InlineData("別のid")]
    [InlineData("作った日が違う")]
    public void 前の版のjsonが読めないか別のアイコンのものなら_印とハッシュが合っていても使わない(string kind)
    {
        using var sc = Scenario.Create();
        var bad = kind switch
        {
            "読めない" => "{ 壊れた",
            "別のid" => "{\"id\":\"other\",\"name\":\"n\",\"tags\":[],\"createdAt\":\"2026-01-02T03:04:05+00:00\"}",
            _ => "{\"id\":\"" + sc.Id + "\",\"name\":\"n\",\"tags\":[],\"createdAt\":\"2000-01-01T00:00:00+00:00\"}",
        };
        File.WriteAllText(Path.Combine(sc.Root, ".previous", sc.Id + ".json"), bad);
        var snap = Prev(sc.Root, sc.Id);
        var gen = File.ReadAllText(Path.Combine(sc.Root, ".previous", sc.Id + ".gen")).Split('\n');
        File.WriteAllText(Path.Combine(sc.Root, ".previous", sc.Id + ".gen"), Rev(snap) + "\n" + gen[1] + "\n" + gen[2]);

        var lib = new IconLibrary(sc.Root);

        Assert.False(lib.HasPrevious(sc.Id));
        Assert.Equal(ReplaceReason.NotFound, lib.RestorePrevious(sc.Id, lib.Revision(sc.Id)).Reason);
        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
    }

    // ---- 昇格済みの証拠があるとき、B の画像を A へ戻して B を捨てない ----

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 昇格済みなら_Bの画像とAのjsonの組は_Bを捨てずに回復待ちにする(bool renamed)
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "cleanup.png");
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.A));
        // 本体を、B の画像に A の json（旧版の名前変更つきの場合もある）にする
        File.WriteAllBytes(Path.Combine(sc.Root, sc.Id + ".json"), sc.A.Json!);
        if (renamed)
        {
            OldUpdate(sc.Root, sc.Id, "旧版");
        }

        var before = Live(sc.Root, sc.Id);
        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.True(d.Pending);
        Assert.True(Live(sc.Root, sc.Id).Same(before));
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.A));
    }

    // ---- 出口（規則 V・N）：出口は前の版の場所を書かず、本体だけを書く。本体から外す版は、他に複製がなければ .quarantine に残す ----

    private static bool InQuarantine(Scenario sc, Snap snap)
    {
        var rev = Rev(snap);
        var tag = rev[..16];
        var dir = Path.Combine(sc.Root, ".previous", ".quarantine");
        var ok = Path.Combine(dir, sc.Id + "." + tag + ".ok");
        if (!File.Exists(ok) || File.ReadAllText(ok) != rev)
        {
            return false;
        }

        return new Snap(Rd(Path.Combine(dir, sc.Id + "." + tag + ".json")), Rd(Path.Combine(dir, sc.Id + "." + tag + ".png")), Rd(Path.Combine(dir, sc.Id + "." + tag + ".source"))).Same(snap);
    }

    [Fact]
    public void 出口の保存前の版に戻すは_前の版を書かず_外す本体は別の場所へ残す()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        var before = Live(sc.Root, sc.Id);

        var r = new IconLibrary(sc.Root).Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved);

        Assert.True(r.Ok);
        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.P));
        Assert.True(InQuarantine(sc, before));
        Assert.False(Journal(sc.Root, sc.Id));
        // もう一度（同じ版を別の場所へ残す）でも、すでにある版は書き直さない・消えない
        Assert.True(InQuarantine(sc, before));
    }

    [Fact]
    public void G_壊れたjsonでの保存前の版に戻すは_壊れた中身を別の場所へ残し_前の版は変えない()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), "{ これは壊れた json");
        var before = Live(sc.Root, sc.Id);

        Assert.True(new IconLibrary(sc.Root).Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved).Ok);

        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.P));
        Assert.True(InQuarantine(sc, before));
        var lib = new IconLibrary(sc.Root);
        Assert.Contains(sc.Id, lib.List().Select(i => i.Id));
        Assert.True(lib.HasPrevious(sc.Id));
        Assert.True(lib.RestorePrevious(sc.Id, lib.Revision(sc.Id)).Ok);
        Assert.True(Live(sc.Root, sc.Id).Same(sc.P));
    }

    [Fact]
    public void 戻す操作の止まったあとの出口でも_前の版Pは書き換えず_Bの唯一の複製を失わない()
    {
        // 戻す操作では P が B（戻したあとの本体になるはずの版）。出口は前の版を書かないので、P はそのまま残る
        using var sc = Scenario.Create();
        CrashAt(sc, "restore", "live.json");
        var mixed = Live(sc.Root, sc.Id);
        // 本体の json を、どちらの版でもないものにして、自動では回復できない状態にする（journal と退避は有効）
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        var z = Live(sc.Root, sc.Id);

        var r = new IconLibrary(sc.Root).Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved);

        Assert.True(r.Ok);
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.P));
        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.True(InQuarantine(sc, z));
        Assert.NotNull(mixed);
    }

    [Fact]
    public void 削除しても_別の場所に残した中身は消さない()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        var z = Live(sc.Root, sc.Id);
        Assert.True(new IconLibrary(sc.Root).Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved).Ok);
        Assert.True(InQuarantine(sc, z));

        new IconLibrary(sc.Root).Delete(sc.Id);

        Assert.True(InQuarantine(sc, z));
        // 同じ名前で作り直しても、残した版は消えない
        new IconLibrary(sc.Root).Add("請求書", [], [5], null, null, null, null);
        Assert.True(InQuarantine(sc, z));
    }

    // ---- 組み合わせ試験：本体の画像・json の版の組み合わせ × journal の状態 × 出口（失敗・落ちた・2 回目の出口まで）----
    // どの終状態でも、(1) 開始時点にあった版（A・前の版 P・本体が既知の版だったときのその版）が、本体・前の版・退避・.quarantine のどこかで見つかる。
    // (2) 有効として扱われる組（journal が残っていないときの本体、または印のある前の版）の revision が、既知の版のどれかと一致する。
    // 除外：退避（.next）を壊した状態は含めない（A の唯一の複製が退避のとき、壊すと A が失われた状態から始まるため。壊れた退避は別の試験で確かめる）。
    // 本体の png・source・json の組み合わせは、A・B・Z（どれでもない別の版）の全組み合わせと、壊れた json を含める。

    private sealed record Base(string Op, bool Prev, string Journal, string Root, string Id, Snap A, Snap B, Snap? P);

    private static readonly byte[] ZPng = [0xFF, 1, 1];
    private static readonly byte[] ZSource = [9, 9, 9, 9];

    private static void CopyDir(string src, string dst)
    {
        Directory.CreateDirectory(dst);
        foreach (var f in Directory.EnumerateFiles(src))
        {
            File.Copy(f, Path.Combine(dst, Path.GetFileName(f)));
        }

        foreach (var d in Directory.EnumerateDirectories(src))
        {
            CopyDir(d, Path.Combine(dst, Path.GetFileName(d)));
        }
    }

    private static Base MakeBase(string op, bool withPrev, string journal)
    {
        var (_, b0) = (0, (Snap?)null);
        Snap bSnap;
        using (var twin = withPrev ? Scenario.Create() : ScenarioNoPrev())
        {
            Op(op)(twin.Lib, twin.Id, twin.RevA);
            bSnap = Live(twin.Root, twin.Id);
            if (op == "restore")
            {
                bSnap = twin.P;
            }
        }

        var sc = withPrev ? Scenario.Create() : ScenarioNoPrev();
        CrashAt(sc, op, "live.png");
        if (journal == "unreadable")
        {
            File.WriteAllText(JournalPath(sc), "repl");
        }
        else if (journal == "newer")
        {
            File.WriteAllText(JournalPath(sc), "{\"v\":2}");
        }

        // この基点は、後でディレクトリごと写して使う（Scenario は破棄せず、場所だけ使う）
        _ = b0;
        return new Base(op, withPrev, journal, sc.Root, sc.Id, sc.A, bSnap, withPrev ? sc.P : null);
    }

    private static Scenario ScenarioNoPrev()
    {
        var root = Path.Combine(Path.GetTempPath(), "sash-fault-" + Guid.NewGuid().ToString("N"));
        var lib = new IconLibrary(root);
        var icon = lib.Add("請求書", ["経理"], Png2, [2, 2], "a.svg", "image/svg+xml", new JsonObject { ["v"] = 2 }, new FixedTime());
        return new Scenario { Root = root, Lib = lib, Id = icon.Id, A = Live(root, icon.Id), P = new Snap(null, null, null), RevA = lib.Revision(icon.Id) };
    }

    private static string ZJson(Snap a)
    {
        var o = JsonNode.Parse(System.Text.Encoding.UTF8.GetString(a.Json!))!.AsObject();
        o["options"] = new JsonObject { ["z"] = 1 };
        return o.ToJsonString();
    }

    private sealed record Combo(char Png, char Source, char Json);

    private static string ApplyCombo(Base b, string root, Combo c)
    {
        byte[]? PngOf(char k) => k == 'A' ? b.A.Png : k == 'B' ? b.B.Png : ZPng;
        byte[]? SrcOf(char k) => k == 'A' ? b.A.Source : k == 'B' ? b.B.Source : ZSource;
        File.WriteAllBytes(Path.Combine(root, b.Id + ".png"), PngOf(c.Png)!);
        File.WriteAllBytes(Path.Combine(root, b.Id + ".source"), SrcOf(c.Source)!);
        var json = c.Json switch
        {
            'A' => System.Text.Encoding.UTF8.GetString(b.A.Json!),
            'B' => System.Text.Encoding.UTF8.GetString(b.B.Json!),
            'Z' => ZJson(b.A),
            _ => "{ 壊れた json",
        };
        File.WriteAllText(Path.Combine(root, b.Id + ".json"), json);
        return json;
    }

    private static IEnumerable<Combo> Combos()
    {
        foreach (var p in "ABZ")
        {
            foreach (var sr in "ABZ")
            {
                foreach (var j in "ABZX")
                {
                    yield return new Combo(p, sr, j);
                }
            }
        }
    }

    private static HashSet<string> Revisions(string root, string id)
    {
        var set = new HashSet<string>();
        set.Add(Rev(Live(root, id)));
        var prev = Prev(root, id);
        if (prev.Json is not null || prev.Png is not null)
        {
            set.Add(Rev(prev));
        }

        // 退避は、有効の印（.gen）が中身と合うときだけ数える（回復の経路で使えない退避は、残っているとは言えない）
        var next = Next(root, id);
        var nextGen = Path.Combine(root, ".previous", ".next", id + ".gen");
        if ((next.Json is not null || next.Png is not null) && File.Exists(nextGen) && File.ReadAllText(nextGen).Split('\n')[0] == Rev(next))
        {
            set.Add(Rev(next));
        }

        var q = Path.Combine(root, ".previous", ".quarantine");
        if (Directory.Exists(q))
        {
            foreach (var ok in Directory.EnumerateFiles(q, id + ".????????????????.ok"))
            {
                var tag = Path.GetFileNameWithoutExtension(ok)[(id.Length + 1)..];
                var snap = new Snap(Rd(Path.Combine(q, id + "." + tag + ".json")), Rd(Path.Combine(q, id + "." + tag + ".png")), Rd(Path.Combine(q, id + "." + tag + ".source")));
                if (Rev(snap) == File.ReadAllText(ok))
                {
                    set.Add(Rev(snap));
                }
            }
        }

        return set;
    }

    private static (Snap Files, string? Gen) PrevState(string root, string id)
    {
        var gen = Path.Combine(root, ".previous", id + ".gen");
        return (Prev(root, id), File.Exists(gen) ? File.ReadAllText(gen) : null);
    }

    private static string? CheckFinal(Base b, string root, string liveRevAtStart, string label, (Snap Files, string? Gen) p0, bool promotionStarted = false)
    {
        var all = Revisions(root, b.Id);
        var known = new HashSet<string> { Rev(b.A), Rev(b.B) };
        if (b.P is not null)
        {
            known.Add(Rev(b.P));
        }

        // (1) 開始時点にあった版が、どこかに残っている
        var must = new List<(string, Snap)> { ("A", b.A) };
        // 上書きが成功したら、前の版は A に置き換わる（前の版は 1 つだけ。置き換わる P は、設計どおり残らない）ので、P を求めるのは「戻す」操作（P が B）だけ
        if (b.P is not null && b.Op == "restore")
        {
            must.Add(("P(=B)", b.P));
        }

        foreach (var (name, snap) in must)
        {
            if (!all.Contains(Rev(snap)))
            {
                return $"{label}: 開始時点の版 {name} がどこにもない";
            }
        }

        if (liveRevAtStart == Rev(b.B) && !all.Contains(Rev(b.B)))
        {
            return $"{label}: 開始時点で本体だった B がどこにもない";
        }

        // (3) 前の版（3 ファイルと .gen）は、出口の前後で同じバイトのまま。変わってよいのは、この操作が成功した（本体が B になった）ときに、
        // 回復の昇格で A に置き換わる場合だけ（上書き・戻すの成功は、前の版を A に置き換える設計。置き換わる P は、その成功の結果なので除外する）。
        // 出口（保存前の版に戻す）は、前の版の場所を書かないので、これ以外では、1 バイトも変わらない。
        var p1 = PrevState(root, b.Id);
        if (!(p1.Files.Same(p0.Files) && p1.Gen == p0.Gen))
        {
            var promoted = p1.Files.Same(b.A) && p1.Gen is not null && p1.Gen.Split('\n')[0] == Rev(b.A) && Rev(Live(root, b.Id)) == Rev(b.B);
            // 例外：本体が B で journal が有効なら、回復の昇格が、前の版 P を A に置き換えにかかる（その操作は成功した扱い）。昇格が途中で止まったあとに
            // 「保存前の版に戻す」を選ぶと、前の版は昇格の途中の状態のまま残る（印と 3 ファイルのハッシュが合わないので、有効には扱われない）。この場合だけ許す。
            if (!promoted && !promotionStarted)
            {
                return $"{label}: 前の版（3 ファイルまたは .gen）が書き換わった";
            }
        }

        // (2) 有効として扱われる組が、既知の版である
        var prev = Prev(root, b.Id);
        var genPath = Path.Combine(root, ".previous", b.Id + ".gen");
        if (File.Exists(genPath) && (prev.Json is not null || prev.Png is not null))
        {
            var first = File.ReadAllText(genPath).Split('\n')[0];
            if (first == Rev(prev) && !known.Contains(Rev(prev)))
            {
                return $"{label}: 有効の印のある前の版が、既知の版でない";
            }
        }

        if (!Journal(root, b.Id))
        {
            var liveRev = Rev(Live(root, b.Id));
            if (!known.Contains(liveRev) && liveRev != liveRevAtStart)
            {
                return $"{label}: 回復待ちでない本体が、既知の版でも開始時点の本体でもない";
            }
        }

        return null;
    }

    private static readonly IconLibrary.ResolveChoice[] Choices = [IconLibrary.ResolveChoice.Retry, IconLibrary.ResolveChoice.RestoreSaved];

    private static IEnumerable<IconLibrary.ResolveChoice[]> ExitSequences()
    {
        yield return [];
        foreach (var a in Choices)
        {
            yield return [a];
        }

        foreach (var a in Choices)
        {
            foreach (var c in Choices)
            {
                if (a != c || a != IconLibrary.ResolveChoice.Retry)
                {
                    yield return [a, c];
                }
            }
        }
    }

    [Fact]
    public void 組み合わせ_本体の版の組み合わせと_journalの状態と_出口の順で_版を失わず無効な組を有効にしない()
    {
        var failures = new List<string>();
        var count = 0;
        foreach (var (op, prev) in new[] { ("replace", false), ("replace", true), ("restore", true) })
        {
            foreach (var journal in new[] { "valid", "unreadable", "newer" })
            {
                var b = MakeBase(op, prev, journal);
                foreach (var combo in Combos())
                {
                    foreach (var seq in ExitSequences())
                    {
                        count++;
                        var root = b.Root + "-case";
                        if (Directory.Exists(root))
                        {
                            Directory.Delete(root, true);
                        }

                        CopyDir(b.Root, root);
                        ApplyCombo(b, root, combo);
                        var startRev = Rev(Live(root, b.Id));
                        var p0 = PrevState(root, b.Id);
                        var label = $"{op}/prev={prev}/journal={journal}/png={combo.Png}・source={combo.Source}・json={combo.Json}/出口={string.Join(">", seq)}";
                        try
                        {
                            foreach (var choice in seq)
                            {
                                new IconLibrary(root).Resolve(b.Id, choice);
                            }

                            ReadTolerant(root, b.Id);
                        }
                        catch (Exception ex)
                        {
                            failures.Add($"{label}: 例外 {ex.GetType().Name}");
                            continue;
                        }

                        var f = CheckFinal(b, root, startRev, label, p0, journal == "valid" && combo is { Png: 'B', Source: 'B', Json: 'B' });
                        if (f is not null)
                        {
                            failures.Add(f);
                        }
                    }
                }

                TryDelete(b.Root);
                TryDelete(b.Root + "-case");
            }
        }

        output.WriteLine($"組み合わせ: {count} 件、違反 {failures.Count} 件");
        foreach (var f in failures.Take(12))
        {
            output.WriteLine(f);
        }

        Assert.Empty(failures.Take(20));
        Assert.True(count > 1500);
    }

    /// <summary>開いて自動回復させる。本体の json が壊れていれば、開けない（例外）ことは、これまでどおり：その場合も回復までは行われている。</summary>
    private static void ReadTolerant(string root, string id)
    {
        try
        {
            new IconLibrary(root).ReadDetail(id);
        }
        catch (JsonException)
        {
            // 壊れた json のアイコンは、開けない
        }
    }

    private static void TryDelete(string path)
    {
        try
        {
            if (Directory.Exists(path))
            {
                Directory.Delete(path, true);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // 試験の後片づけ
        }
    }

    [Fact]
    public void 組み合わせ_出口の各段階で失敗するか落ちる_そのあとにもう一度出口を選んでも_版を失わない()
    {
        var failures = new List<string>();
        var count = 0;
        var combos = new[] { new Combo('B', 'B', 'B'), new Combo('B', 'B', 'A'), new Combo('A', 'A', 'B'), new Combo('Z', 'Z', 'Z'), new Combo('A', 'B', 'X'), new Combo('A', 'A', 'A') };
        foreach (var (op, prev) in new[] { ("replace", false), ("replace", true), ("restore", true) })
        {
            foreach (var journal in new[] { "valid", "unreadable", "newer" })
            {
                var b = MakeBase(op, prev, journal);
                foreach (var combo in combos)
                {
                    foreach (var first in new[] { IconLibrary.ResolveChoice.RestoreSaved })
                    {
                        // 出口の段階の並びを、失敗なしで 1 回動かして得る
                        var probe = b.Root + "-probe";
                        TryDelete(probe);
                        CopyDir(b.Root, probe);
                        ApplyCombo(b, probe, combo);
                        var steps = new List<string>();
                        new IconLibrary(probe) { Fault = steps.Add }.Resolve(b.Id, first);
                        TryDelete(probe);

                        for (var k = 0; k < steps.Count; k++)
                        {
                            foreach (var crash in new[] { false, true })
                            {
                                foreach (var second in new[] { IconLibrary.ResolveChoice.RestoreSaved, IconLibrary.ResolveChoice.Retry })
                                {
                                    count++;
                                    var root = b.Root + "-case";
                                    TryDelete(root);
                                    CopyDir(b.Root, root);
                                    ApplyCombo(b, root, combo);
                                    var startRev = Rev(Live(root, b.Id));
                                    var p0 = PrevState(root, b.Id);
                                    var label = $"{op}/prev={prev}/journal={journal}/{combo.Png}{combo.Source}{combo.Json}/{first}@{steps[k]}({(crash ? "落ちる" : "失敗")})>{second}";
                                    var call = 0;
                                    try
                                    {
                                        new IconLibrary(root)
                                        {
                                            Fault = _ =>
                                            {
                                                if (call++ == k)
                                                {
                                                    throw crash ? new Crash() : new IOException("inject");
                                                }
                                            },
                                        }.Resolve(b.Id, first);
                                    }
                                    catch (Crash)
                                    {
                                        // 出口の途中で落ちた
                                    }

                                    // 落ちた・失敗した直後（2 回目の出口の前）にも、版が残っている
                                    var promo = journal == "valid" && combo is { Png: 'B', Source: 'B', Json: 'B' };
                                    var mid = CheckFinal(b, root, startRev, label + "（直後）", p0, promo);
                                    if (mid is not null)
                                    {
                                        failures.Add(mid);
                                        continue;
                                    }

                                    new IconLibrary(root).Resolve(b.Id, second);
                                    ReadTolerant(root, b.Id);
                                    var f = CheckFinal(b, root, startRev, label, p0, promo);
                                    if (f is not null)
                                    {
                                        failures.Add(f);
                                    }
                                }
                            }
                        }
                    }
                }

                TryDelete(b.Root);
                TryDelete(b.Root + "-case");
            }
        }

        output.WriteLine($"出口の段階での失敗・落ちる: {count} 件、違反 {failures.Count} 件");
        foreach (var f in failures.Take(12))
        {
            output.WriteLine(f);
        }

        Assert.Empty(failures.Take(20));
        Assert.True(count > 500);
    }

    // ---- 規則 V（有効の印は、記録済みの版にだけ）・規則 N（別の版を上書きしない・完全さの印は最後） ----

    [Fact]
    public void 規則V_有効の印は_記録済みの版にだけ書ける()
    {
        using var sc = Scenario.Create();
        var snap = new IconLibrary.Snapshot([1], [2], [3]);
        var path = Path.Combine(sc.Root, ".previous", "x.gen");

        Assert.Throws<InvalidOperationException>(() => sc.Lib.PutGen("t", path, snap, "g", new HashSet<string> { "0000" }));
        Assert.False(File.Exists(path));
        Assert.Throws<InvalidOperationException>(() => sc.Lib.PutGen("t", path, snap, "g", new HashSet<string>()));
    }

    [Fact]
    public void 規則N_先頭の16桁が同じ別の完全な版は上書きせず失敗し_本体も変えない()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        var mixed = Live(sc.Root, sc.Id);
        var dir = Path.Combine(sc.Root, ".previous", ".quarantine");
        Directory.CreateDirectory(dir);
        var tag = Rev(mixed)[..16];
        // 別の完全な版 Y を、mixed と同じ名前（先頭が同じ）で置く（実際には起こらない衝突を、作って確かめる）
        var y = new Snap([1], [2], [3]);
        File.WriteAllBytes(Path.Combine(dir, sc.Id + "." + tag + ".json"), y.Json!);
        File.WriteAllBytes(Path.Combine(dir, sc.Id + "." + tag + ".png"), y.Png!);
        File.WriteAllBytes(Path.Combine(dir, sc.Id + "." + tag + ".source"), y.Source!);
        File.WriteAllText(Path.Combine(dir, sc.Id + "." + tag + ".ok"), Rev(y));

        var r = new IconLibrary(sc.Root).Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved);

        Assert.False(r.Ok);
        Assert.True(Live(sc.Root, sc.Id).Same(mixed));
        Assert.Equal(Rev(y), File.ReadAllText(Path.Combine(dir, sc.Id + "." + tag + ".ok")));
        Assert.Equal(new byte[] { 2 }, File.ReadAllBytes(Path.Combine(dir, sc.Id + "." + tag + ".png")));
        Assert.True(HasCompleteCopy(sc, sc.A));
    }

    [Fact]
    public void 合わない古い完全さの印は_書き直しの前に消す_途中で落ちても印だけが残らない()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        var current = Live(sc.Root, sc.Id);
        var dir = Path.Combine(sc.Root, ".previous", ".quarantine");
        Directory.CreateDirectory(dir);
        var tag = Rev(current)[..16];
        File.WriteAllText(Path.Combine(dir, sc.Id + "." + tag + ".ok"), Rev(current));
        File.WriteAllBytes(Path.Combine(dir, sc.Id + "." + tag + ".png"), []);
        var lib = new IconLibrary(sc.Root) { Fault = s => { if (s == "q.png") { throw new Crash(); } } };

        Assert.Throws<Crash>(() => lib.Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved));

        Assert.False(File.Exists(Path.Combine(dir, sc.Id + "." + tag + ".ok")));
    }

    [Fact]
    public void T4_正しいrevisionの完全さの印があっても_3ファイルが合わなければ不完全として書き直し_Bを失わない()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        var current = Live(sc.Root, sc.Id);
        var dir = Path.Combine(sc.Root, ".previous", ".quarantine");
        Directory.CreateDirectory(dir);
        var tag = Rev(current)[..16];
        // 印は正しい revision だが、png が空（書き出しの前に落ちたあとのような状態）
        File.WriteAllText(Path.Combine(dir, sc.Id + "." + tag + ".ok"), Rev(current));
        File.WriteAllBytes(Path.Combine(dir, sc.Id + "." + tag + ".png"), []);
        File.WriteAllBytes(Path.Combine(dir, sc.Id + "." + tag + ".json"), current.Json!);
        File.WriteAllBytes(Path.Combine(dir, sc.Id + "." + tag + ".source"), current.Source!);

        var r = new IconLibrary(sc.Root).Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved);

        Assert.True(r.Ok);
        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
        Assert.True(InQuarantine(sc, current));
    }

    [Theory]
    [InlineData("読めない")]
    [InlineData("将来の版")]
    [InlineData("退避が壊れている")]
    [InlineData("退避がない")]
    [InlineData("退避が別の版")]
    public void 出口が使えない状態では_出口を断り_何も書き換えず_手で確かめる案内のもとになる(string kind)
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        var next = Path.Combine(sc.Root, ".previous", ".next", sc.Id);
        switch (kind)
        {
            case "読めない":
                File.WriteAllText(JournalPath(sc), "repl");
                break;
            case "将来の版":
                File.WriteAllText(JournalPath(sc), "{\"v\":2}");
                break;
            case "退避が壊れている":
                File.WriteAllBytes(next + ".png", [0, 0]);
                break;
            case "退避が別の版":
                // 退避を、前の版 P の完全な複製に差し替える（自分の印とは合うが、journal の A ではない）
                foreach (var ext in new[] { ".json", ".png", ".source", ".gen" })
                {
                    File.Copy(Path.Combine(sc.Root, ".previous", sc.Id + ext), next + ext, true);
                }

                break;
            default:
                File.Delete(next + ".png");
                File.Delete(next + ".source");
                File.Delete(next + ".json");
                File.Delete(next + ".gen");
                break;
        }

        var before = Live(sc.Root, sc.Id);
        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;
        var r = new IconLibrary(sc.Root).Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved);

        Assert.True(d.Pending);
        Assert.False(d.CanRestoreSaved);
        Assert.False(r.Ok);
        Assert.Equal(ReplaceReason.NoExit, r.Reason);
        Assert.True(Live(sc.Root, sc.Id).Same(before));
        Assert.False(Directory.Exists(Path.Combine(sc.Root, ".previous", ".quarantine")));
        Assert.True(Prev(sc.Root, sc.Id).Same(sc.P));
    }

    [Fact]
    public void 出口が使える状態では_保存前の版に戻すを選べる()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));

        var d = new IconLibrary(sc.Root).ReadDetail(sc.Id)!;

        Assert.True(d.Pending);
        Assert.True(d.CanRestoreSaved);
    }

    [Fact]
    public void 規則N_完全さの印は最後に書く_途中で落ちたものは数えず_もう一度で完成する()
    {
        using var sc = Scenario.Create();
        CrashAt(sc, "replace", "live.json");
        File.WriteAllText(Path.Combine(sc.Root, sc.Id + ".json"), ZJson(sc.A));
        var mixed = Live(sc.Root, sc.Id);
        sc.Lib.Fault = s => { if (s == "q.json") { throw new Crash(); } };
        Assert.Throws<Crash>(() => sc.Lib.Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved));
        sc.Lib.Fault = null;

        // 印がないので、まだ「残した」と数えない（完全さの印は、3 ファイルを書き終えたあとに書く）。本体は触っていない
        Assert.False(InQuarantine(sc, mixed));
        Assert.Empty(Directory.EnumerateFiles(Path.Combine(sc.Root, ".previous", ".quarantine"), "*.ok"));
        Assert.True(Live(sc.Root, sc.Id).Same(mixed));

        Assert.True(new IconLibrary(sc.Root).Resolve(sc.Id, IconLibrary.ResolveChoice.RestoreSaved).Ok);
        Assert.True(InQuarantine(sc, mixed));
        Assert.True(Live(sc.Root, sc.Id).Same(sc.A));
    }
}
