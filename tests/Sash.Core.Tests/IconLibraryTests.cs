using System.Text.Json.Nodes;
using Sash.Core.Library;

namespace Sash.Core.Tests;

public class IconLibraryTests
{
    private static readonly byte[] Png = [0x89, 0x50, 0x4E, 0x47];

    [Fact]
    public void 保存して一覧と中身を読み戻せる()
    {
        using var book = new TestWorkbook();
        var lib = new IconLibrary(Path.Combine(book.BackupRoot, "icons"));

        var icon = lib.Add("集計 ボタン", ["社内", " 社内 ", "集計"], Png, [1, 2, 3], "sum.svg", "image/svg+xml", new JsonObject { ["padding"] = 8 });

        var listed = Assert.Single(lib.List());
        Assert.Equal(icon.Id, listed.Id);
        Assert.Equal(["社内", "集計"], listed.Tags);
        Assert.Equal(Png, lib.ReadPng(icon.Id));
        Assert.Equal(new byte[] { 1, 2, 3 }, lib.ReadSource(icon.Id));
        Assert.Equal(8, lib.Get(icon.Id)!.Options!["padding"]!.GetValue<int>());
    }

    [Fact]
    public void 件数は一覧と同じ数え方で壊れたものや欠けたものは数えない()
    {
        using var book = new TestWorkbook();
        var root = Path.Combine(book.BackupRoot, "icons");
        var lib = new IconLibrary(root);
        Assert.Equal(0, lib.Count());

        var a = lib.Add("a", [], Png, null, null, null, null);
        lib.Add("b", [], Png, null, null, null, null);
        Assert.Equal(2, lib.Count());
        Assert.Equal(lib.List().Count, lib.Count());

        // 壊れた json と、PNG のない json は数えない（List と同じ）
        File.WriteAllText(Path.Combine(root, "broken.json"), "{ not json");
        File.Delete(Path.Combine(root, a.Id + ".png"));
        Assert.Equal(1, lib.Count());
        Assert.Equal(lib.List().Count, lib.Count());

        lib.Delete(lib.List()[0].Id);
        Assert.Equal(0, lib.Count());
    }

    [Fact]
    public void 同じ名前は連番になり危ない文字は置き換える()
    {
        using var book = new TestWorkbook();
        var lib = new IconLibrary(Path.Combine(book.BackupRoot, "icons"));

        var a = lib.Add("a/b:c", [], Png, null, null, null, null);
        var b = lib.Add("a/b:c", [], Png, null, null, null, null);

        Assert.Equal("a_b_c", a.Id);
        Assert.Equal("a_b_c-2", b.Id);
        Assert.Null(lib.ReadSource(a.Id));
    }

    [Fact]
    public void 名前とタグを変更し削除できる()
    {
        using var book = new TestWorkbook();
        var lib = new IconLibrary(Path.Combine(book.BackupRoot, "icons"));
        var icon = lib.Add("x", [], Png, null, null, null, null);

        lib.Update(icon.Id, "新しい名前", ["t"]);
        Assert.Equal("新しい名前", lib.Get(icon.Id)!.Name);

        lib.Delete(icon.Id);
        Assert.Empty(lib.List());
        Assert.Throws<ArgumentException>(() => lib.Delete("../x"));
    }

    [Fact]
    public void 壊れたファイルや画像のない項目は一覧に出さない()
    {
        using var book = new TestWorkbook();
        var root = Path.Combine(book.BackupRoot, "icons");
        var lib = new IconLibrary(root);
        lib.Add("ok", [], Png, null, null, null, null);
        File.WriteAllText(Path.Combine(root, "broken.json"), "{");
        File.WriteAllText(Path.Combine(root, "nopng.json"), "{\"id\":\"nopng\",\"name\":\"n\"}");

        Assert.Equal(["ok"], lib.List().Select(i => i.Id));
    }

    [Fact]
    public void 長い名前を2回保存しても読み書きと削除ができる()
    {
        using var book = new TestWorkbook();
        var lib = new IconLibrary(Path.Combine(book.BackupRoot, "icons"));
        var name = new string('あ', 70);

        var a = lib.Add(name, [], Png, [9], "a.png", "image/png", null);
        var b = lib.Add(name, [], Png, null, null, null, null);
        var c = lib.Add(name, [], Png, null, null, null, null);

        Assert.Equal(IconLibrary.MaxSlugLength, a.Id.Length);
        Assert.EndsWith("-2", b.Id, StringComparison.Ordinal);
        Assert.EndsWith("-3", c.Id, StringComparison.Ordinal);
        Assert.True(b.Id.Length <= IconLibrary.MaxSlugLength);
        Assert.Equal(3, lib.List().Count);
        Assert.Equal(Png, lib.ReadPng(b.Id));
        Assert.Equal(new byte[] { 9 }, lib.ReadSource(a.Id));
        lib.Delete(b.Id);
        Assert.Equal(2, lib.List().Count);
    }

    [Fact]
    public void 切り詰めた末尾の空白や点は落とす()
    {
        using var book = new TestWorkbook();
        var lib = new IconLibrary(Path.Combine(book.BackupRoot, "icons"));
        // 60 文字目のあたりに空白と点が来る名前
        var name = new string('a', 58) + " .b" + new string('c', 10);

        var a = lib.Add(name, [], Png, null, null, null, null);
        var b = lib.Add(name, [], Png, null, null, null, null);

        Assert.Equal(new string('a', 58), a.Id);
        Assert.Equal(new string('a', 58) + "-2", b.Id);
        Assert.Equal(Png, lib.ReadPng(a.Id));
        Assert.Equal(Png, lib.ReadPng(b.Id));

        // 連番で切り詰めた位置に空白が来る場合
        var spaced = new string('d', 57) + " " + new string('e', 10);
        lib.Add(spaced, [], Png, null, null, null, null);
        var d2 = lib.Add(spaced, [], Png, null, null, null, null);
        Assert.Equal(new string('d', 57) + "-2", d2.Id);
        Assert.Equal(Png, lib.ReadPng(d2.Id));
    }

    [Theory]
    [InlineData("")]
    [InlineData(".")]
    [InlineData("..")]
    [InlineData("a..b")]
    [InlineData("../x")]
    [InlineData(@"a\b")]
    [InlineData("a/b")]
    [InlineData(" a")]
    [InlineData("a ")]
    [InlineData(".a")]
    [InlineData("a.")]
    [InlineData("a:b")]
    public void 危ないidは受け付けない(string id) => Assert.False(IconLibrary.IsValidId(id));

    [Fact]
    public void idの長さには上限がある()
    {
        Assert.True(IconLibrary.IsValidId(new string('a', IconLibrary.MaxIdLength)));
        Assert.False(IconLibrary.IsValidId(new string('a', IconLibrary.MaxIdLength + 1)));
        Assert.True(IconLibrary.IsValidId("集計_ボタン-2"));
    }

    [Fact]
    public void Windowsの予約名はidにしない() => Assert.Equal("con_", IconLibrary.Slug("CON").ToLowerInvariant());

    [Fact]
    public void 目録のidがパスとして危なければ一覧に出さない()
    {
        using var book = new TestWorkbook();
        var root = Path.Combine(book.BackupRoot, "icons");
        var lib = new IconLibrary(root);
        lib.Add("ok", [], Png, null, null, null, null);
        File.WriteAllText(Path.Combine(root, "evil.json"), "{\"id\":\"../ok\",\"name\":\"n\"}");

        Assert.Equal(["ok"], lib.List().Select(i => i.Id));
    }

    // ---- 上書き保存（SPEC §26.1） ----

    private static readonly byte[] Png2 = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A];

    private static (IconLibrary Lib, string Root, LibraryIcon Icon) WithIcon(TestWorkbook book, string name = "請求書", byte[]? source = null)
    {
        var root = Path.Combine(book.BackupRoot, "icons");
        var lib = new IconLibrary(root);
        var icon = lib.Add(name, ["経理"], Png, source ?? [1, 2, 3], "a.svg", "image/svg+xml", new JsonObject { ["padding"] = 8 });
        return (lib, root, icon);
    }

    [Fact]
    public void 上書きすると同じidのまま中身と並びの基準の日付を保つ()
    {
        using var book = new TestWorkbook();
        var (lib, _, icon) = WithIcon(book);
        var rev = lib.Revision(icon.Id);

        var r = lib.Replace(icon.Id, rev, Png2, [9, 9], "b.png", "image/png", new JsonObject { ["padding"] = 12 }, null, null);

        Assert.True(r.Ok);
        Assert.Null(r.Reason);
        Assert.Equal(lib.Revision(icon.Id), r.Revision);
        Assert.NotEqual(rev, r.Revision);
        Assert.Single(lib.List());
        Assert.Equal(Png2, lib.ReadPng(icon.Id));
        Assert.Equal(new byte[] { 9, 9 }, lib.ReadSource(icon.Id));
        var got = lib.Get(icon.Id)!;
        Assert.Equal(icon.Id, got.Id);
        Assert.Equal(icon.CreatedAt, got.CreatedAt);
        Assert.Equal("請求書", got.Name);
        Assert.Equal(["経理"], got.Tags);
        Assert.Equal("b.png", got.SourceName);
        Assert.Equal(12, got.Options!["padding"]!.GetValue<int>());
    }

    [Fact]
    public void 名前とタグは渡したときだけ変える()
    {
        using var book = new TestWorkbook();
        var (lib, _, icon) = WithIcon(book);

        var r = lib.Replace(icon.Id, lib.Revision(icon.Id), Png2, null, null, null, null, "  請求書（新）  ", ["a", " a ", "b"]);

        Assert.True(r.Ok);
        var got = lib.Get(icon.Id)!;
        Assert.Equal("請求書（新）", got.Name);
        Assert.Equal(["a", "b"], got.Tags);
        // source を渡さなければ、source はなくなり、元画像の名前も消える（加工し直せない状態を、前のものと取り違えない）
        Assert.Null(lib.ReadSource(icon.Id));
        Assert.Null(got.SourceName);
    }

    [Fact]
    public void 上書き前の版を1つ残し旧版の一覧には出さない()
    {
        using var book = new TestWorkbook();
        var (lib, root, icon) = WithIcon(book);
        Assert.False(lib.HasPrevious(icon.Id));

        lib.Replace(icon.Id, lib.Revision(icon.Id), Png2, [7], "b", "x", null, null, null);

        Assert.True(lib.HasPrevious(icon.Id));
        Assert.Contains(icon.Id, lib.PreviousIds(lib.List()));
        Assert.Equal(Png, File.ReadAllBytes(Path.Combine(root, ".previous", icon.Id + ".png")));
        Assert.Equal(new byte[] { 1, 2, 3 }, File.ReadAllBytes(Path.Combine(root, ".previous", icon.Id + ".source")));
        // 旧版の一覧（直下の *.json だけ）にも、件数にも、前の版は出ない
        Assert.Single(Directory.EnumerateFiles(root, "*.json"));
        Assert.Single(lib.List());
        Assert.Equal(1, lib.Count());

        // 2 回上書きしても残るのは直前の 1 つだけ
        lib.Replace(icon.Id, lib.Revision(icon.Id), [5], null, null, null, null, null, null);
        Assert.Equal(Png2, File.ReadAllBytes(Path.Combine(root, ".previous", icon.Id + ".png")));
    }

    [Fact]
    public void 前の版へ戻すと入れ替わりもう一度戻すと戻す前に戻る()
    {
        using var book = new TestWorkbook();
        var (lib, _, icon) = WithIcon(book);
        lib.Replace(icon.Id, lib.Revision(icon.Id), Png2, null, null, null, null, null, null);
        Assert.Null(lib.ReadSource(icon.Id));

        var back = lib.RestorePrevious(icon.Id, lib.Revision(icon.Id));

        // source のある版と、ない版の入れ替え（片方にだけ source がある場合）
        Assert.True(back.Ok);
        Assert.Equal(Png, lib.ReadPng(icon.Id));
        Assert.Equal(new byte[] { 1, 2, 3 }, lib.ReadSource(icon.Id));
        Assert.Equal("a.svg", lib.Get(icon.Id)!.SourceName);
        Assert.Equal(lib.Revision(icon.Id), back.Revision);

        var forward = lib.RestorePrevious(icon.Id, lib.Revision(icon.Id));
        Assert.True(forward.Ok);
        Assert.Equal(Png2, lib.ReadPng(icon.Id));
        Assert.Null(lib.ReadSource(icon.Id));
        Assert.Null(lib.Get(icon.Id)!.SourceName);
    }

    [Fact]
    public void 前の版がなければ戻せない()
    {
        using var book = new TestWorkbook();
        var (lib, _, icon) = WithIcon(book);

        var r = lib.RestorePrevious(icon.Id, lib.Revision(icon.Id));

        Assert.False(r.Ok);
        Assert.Equal(ReplaceReason.NotFound, r.Reason);
        Assert.Equal(Png, lib.ReadPng(icon.Id));
    }

    [Fact]
    public void 開いたあとに変えられていたら衝突として書かない()
    {
        using var book = new TestWorkbook();
        var (lib, _, icon) = WithIcon(book);
        var opened = lib.Revision(icon.Id);

        // ほかの人（または別の窓）が先に上書きした
        Assert.True(lib.Replace(icon.Id, opened, Png2, null, null, null, null, null, null).Ok);

        var mine = lib.Replace(icon.Id, opened, [4, 4], null, null, null, null, null, null);

        Assert.False(mine.Ok);
        Assert.Equal(ReplaceReason.Conflict, mine.Reason);
        Assert.Equal(Png2, lib.ReadPng(icon.Id));
        // 衝突のときは、前の版も動かさない（先に上書きした人の「前の版」が、そのまま残る）
        var restore = lib.RestorePrevious(icon.Id, opened);
        Assert.Equal(ReplaceReason.Conflict, restore.Reason);
    }

    [Fact]
    public void 旧版が名前やタグを書き換えても衝突になる()
    {
        using var book = new TestWorkbook();
        var (lib, _, icon) = WithIcon(book);
        var opened = lib.Revision(icon.Id);

        lib.Update(icon.Id, "別名", null);

        Assert.NotEqual(opened, lib.Revision(icon.Id));
        Assert.Equal(ReplaceReason.Conflict, lib.Replace(icon.Id, opened, Png2, null, null, null, null, null, null).Reason);
    }

    [Fact]
    public void 消されたアイコンは見つからない()
    {
        using var book = new TestWorkbook();
        var (lib, _, icon) = WithIcon(book);
        var rev = lib.Revision(icon.Id);
        lib.Delete(icon.Id);

        Assert.Equal(ReplaceReason.NotFound, lib.Replace(icon.Id, rev, Png2, null, null, null, null, null, null).Reason);
        Assert.Equal(ReplaceReason.NotFound, lib.RestorePrevious(icon.Id, rev).Reason);
        // ないアイコンのために、前の版のフォルダも錠も作らない
        Assert.False(Directory.Exists(Path.Combine(lib.Root, ".previous")));
    }

    [Fact]
    public void 壊れたjsonは例外にせず壊れていると返し何も書かない()
    {
        using var book = new TestWorkbook();
        var (lib, root, icon) = WithIcon(book);
        File.WriteAllText(Path.Combine(root, icon.Id + ".json"), "{ not json");

        // revision は生のバイトから作るので、壊れていても取れる
        var rev = lib.Revision(icon.Id);
        var r = lib.Replace(icon.Id, rev, Png2, null, null, null, null, null, null);

        Assert.False(r.Ok);
        Assert.Equal(ReplaceReason.Broken, r.Reason);
        Assert.Equal(Png, lib.ReadPng(icon.Id));
        Assert.False(lib.HasPrevious(icon.Id));
    }

    [Fact]
    public void 中のidが違うjsonも壊れているとして断る()
    {
        using var book = new TestWorkbook();
        var (lib, root, icon) = WithIcon(book);
        File.WriteAllText(Path.Combine(root, icon.Id + ".json"), "{\"id\":\"other\",\"name\":\"n\"}");

        Assert.Equal(ReplaceReason.Broken, lib.Replace(icon.Id, lib.Revision(icon.Id), Png2, null, null, null, null, null, null).Reason);
    }

    [Fact]
    public void 同時に上書きしても勝つのは1つだけ()
    {
        using var book = new TestWorkbook();
        var (lib, _, icon) = WithIcon(book);
        var opened = lib.Revision(icon.Id);
        const int N = 8;
        using var gate = new Barrier(N);
        var results = new ReplaceResult[N];

        Parallel.For(0, N, new ParallelOptions { MaxDegreeOfParallelism = N }, i =>
        {
            gate.SignalAndWait();
            results[i] = new IconLibrary(lib.Root).Replace(icon.Id, opened, [(byte)i, 1, 2], null, null, null, null, null, null);
        });

        Assert.Equal(1, results.Count(r => r.Ok));
        Assert.All(results.Where(r => !r.Ok), r => Assert.Equal(ReplaceReason.Conflict, r.Reason));
        // 勝った版が、そのまま読める（半端に混ざっていない）
        var won = results.Single(r => r.Ok);
        Assert.Equal(won.Revision, lib.Revision(icon.Id));
        Assert.Equal(3, lib.ReadPng(icon.Id).Length);
        Assert.Equal(Png, File.ReadAllBytes(Path.Combine(lib.Root, ".previous", icon.Id + ".png")));
    }

    [Fact]
    public void 一時ファイルの場所に権限がなければ拒否と返し元は壊れない()
    {
        using var book = new TestWorkbook();
        var (lib, root, icon) = WithIcon(book);
        // root で動くテストでも再現できるよう、権限ではなく「png の一時ファイルの場所がディレクトリ」で書き込みを失敗させる
        Directory.CreateDirectory(Path.Combine(root, icon.Id + ".png.tmp"));

        var r = lib.Replace(icon.Id, lib.Revision(icon.Id), Png2, [5], "b", "x", null, "壊れる名前", null);

        Assert.False(r.Ok);
        Assert.Equal(ReplaceReason.Denied, r.Reason);
        Assert.Equal(Png, lib.ReadPng(icon.Id));
        Assert.Equal(new byte[] { 1, 2, 3 }, lib.ReadSource(icon.Id));
        Assert.Equal("請求書", lib.Get(icon.Id)!.Name);
    }

    [Fact]
    public void 途中で失敗したら元の版へ戻す()
    {
        using var book = new TestWorkbook();
        var (lib, root, icon) = WithIcon(book);
        // png は入れ替えられるが、source の一時ファイルの場所がディレクトリなので、2 つ目で失敗する
        Directory.CreateDirectory(Path.Combine(root, icon.Id + ".source.tmp"));
        var before = lib.Revision(icon.Id);

        var r = lib.Replace(icon.Id, before, Png2, [5], "b", "x", null, null, null);

        Assert.False(r.Ok);
        Assert.Equal(ReplaceReason.Denied, r.Reason);
        Assert.Equal(before, lib.Revision(icon.Id));
        Assert.Equal(Png, lib.ReadPng(icon.Id));
    }

    [Fact]
    public void 保存先につながらなければつながらないと返す()
    {
        using var book = new TestWorkbook();
        var (lib, root, icon) = WithIcon(book);
        var rev = lib.Revision(icon.Id);
        // .previous を作れない（同じ名前のファイルがある）状態
        File.WriteAllText(Path.Combine(root, ".previous"), "x");

        var r = lib.Replace(icon.Id, rev, Png2, null, null, null, null, null, null);

        Assert.False(r.Ok);
        Assert.Equal(ReplaceReason.Unreachable, r.Reason);
        Assert.Equal(Png, lib.ReadPng(icon.Id));
    }

    [Fact]
    public void ルートが消えていたらアイコンが見つからない()
    {
        using var book = new TestWorkbook();
        var lib = new IconLibrary(Path.Combine(book.BackupRoot, "missing"));

        var r = lib.Replace("x", "r", Png, null, null, null, null, null, null);

        // ルートがなければ、見つからない扱いで、何も作らない（ルートも作り直さない。作るのは Add だけ）
        Assert.False(r.Ok);
        Assert.Equal(ReplaceReason.NotFound, r.Reason);
        Assert.False(Directory.Exists(lib.Root));
    }

    [Fact]
    public void 長い日本語のidでも上書きと復元ができる()
    {
        using var book = new TestWorkbook();
        var name = new string('あ', 70);
        var (lib, root, icon) = WithIcon(book, name);
        Assert.Equal(IconLibrary.MaxSlugLength, icon.Id.Length);

        Assert.True(lib.Replace(icon.Id, lib.Revision(icon.Id), Png2, null, null, null, null, null, null).Ok);
        Assert.True(lib.RestorePrevious(icon.Id, lib.Revision(icon.Id)).Ok);
        Assert.Equal(Png, lib.ReadPng(icon.Id));
        Assert.True(File.Exists(Path.Combine(root, ".previous", icon.Id + ".png")));
    }

    [Fact]
    public void 同名の連番のアイコンどうしで前の版が混ざらない()
    {
        using var book = new TestWorkbook();
        var root = Path.Combine(book.BackupRoot, "icons");
        var lib = new IconLibrary(root);
        var a = lib.Add("x", [], [1], null, null, null, null);
        var b = lib.Add("x", [], [2], null, null, null, null);
        Assert.Equal("x-2", b.Id);

        lib.Replace(b.Id, lib.Revision(b.Id), [3], null, null, null, null, null, null);

        Assert.True(lib.HasPrevious(b.Id));
        Assert.False(lib.HasPrevious(a.Id));
        Assert.Equal(new byte[] { 1 }, lib.ReadPng(a.Id));
    }

    [Fact]
    public void 削除すると前の版と錠も消える()
    {
        using var book = new TestWorkbook();
        var (lib, root, icon) = WithIcon(book);
        lib.Replace(icon.Id, lib.Revision(icon.Id), Png2, null, null, null, null, null, null);

        lib.Delete(icon.Id);

        Assert.Empty(Directory.EnumerateFiles(Path.Combine(root, ".previous")));
        Assert.Empty(lib.PreviousIds(lib.List()));
    }

    [Fact]
    public void 旧版の形のjsonでも上書きできる()
    {
        using var book = new TestWorkbook();
        var root = Path.Combine(book.BackupRoot, "icons");
        Directory.CreateDirectory(root);
        // Options だけある旧版の json（新しい項目は何もない）
        File.WriteAllText(Path.Combine(root, "old.json"), "{\"id\":\"old\",\"name\":\"古い\",\"tags\":[],\"createdAt\":\"2026-01-02T03:04:05+00:00\",\"options\":{\"padding\":4}}");
        File.WriteAllBytes(Path.Combine(root, "old.png"), Png);
        var lib = new IconLibrary(root);

        var r = lib.Replace("old", lib.Revision("old"), Png2, null, null, null, new JsonObject { ["padding"] = 5 }, null, null);

        Assert.True(r.Ok);
        Assert.Equal(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero), lib.Get("old")!.CreatedAt);
        Assert.Equal(5, lib.Get("old")!.Options!["padding"]!.GetValue<int>());
    }

    [Fact]
    public void 不正なidでは上書きできない()
    {
        using var book = new TestWorkbook();
        var (lib, _, _) = WithIcon(book);

        Assert.Throws<ArgumentException>(() => lib.Replace("../x", "r", Png, null, null, null, null, null, null));
        Assert.Throws<ArgumentException>(() => lib.RestorePrevious("a:b", "r"));
        Assert.Throws<ArgumentException>(() => lib.Revision(".."));
    }

    [Fact]
    public void revisionは中身が同じなら同じで1バイトでも違えば変わる()
    {
        using var book = new TestWorkbook();
        var (lib, root, icon) = WithIcon(book);
        var a = lib.Revision(icon.Id);
        Assert.Equal(a, lib.Revision(icon.Id));
        Assert.Matches("^[0-9a-f]{64}$", a);

        File.WriteAllBytes(Path.Combine(root, icon.Id + ".source"), [1, 2, 4]);
        Assert.NotEqual(a, lib.Revision(icon.Id));
        // source を消した状態は、空の source とは区別しない（ないファイルは空として数える）
        File.WriteAllBytes(Path.Combine(root, icon.Id + ".source"), []);
        var empty = lib.Revision(icon.Id);
        File.Delete(Path.Combine(root, icon.Id + ".source"));
        Assert.Equal(empty, lib.Revision(icon.Id));
    }

    [Theory]
    [InlineData(@"\\server\share\icons", true)]
    [InlineData("//server/share/icons", true)]
    [InlineData(@"\\?\UNC\server\share", true)]
    [InlineData(@"\\?\C:\icons", false)]
    [InlineData(@"C:\Users\a\icons", false)]
    [InlineData("/home/a/icons", false)]
    [InlineData("", false)]
    public void 共有フォルダのパスを見分ける(string path, bool unc) => Assert.Equal(unc, IconLibrary.IsUncPath(path));

    [Fact]
    public void 保存先の状態は書けるかを実際に確かめる()
    {
        using var book = new TestWorkbook();
        var root = Path.Combine(book.BackupRoot, "icons");
        var lib = new IconLibrary(root);
        Directory.CreateDirectory(root);

        var p = lib.Probe();
        Assert.True(p.Writable);
        Assert.False(p.Network);
        Assert.Equal(root, p.Root);
        // 確かめた一時ファイルは残さない
        Assert.Empty(Directory.EnumerateFiles(root));

        // 書けない場所（ルートの位置に同名のファイルがある）
        var blocked = new IconLibrary(Path.Combine(book.BackupRoot, "file"));
        File.WriteAllText(Path.Combine(book.BackupRoot, "file"), "x");
        Assert.False(blocked.Probe().Writable);
    }

    // ---- 見直しへの対応：前の版を壊す・失う経路（失敗の注入） ----
    // 失敗は、権限ではなく「一時ファイルの場所にディレクトリを置く」で起こす（root で動いても再現できる）。

    private static string Prev(string root, string id, string ext) => Path.Combine(root, ".previous", id + ext);

    /// <summary>v1 → v2 と上書きして、前の版（v1）がある状態にする。</summary>
    private static (IconLibrary Lib, string Root, string Id, string RevV2) WithPrevious(TestWorkbook book)
    {
        var (lib, root, icon) = WithIcon(book);
        var r = lib.Replace(icon.Id, lib.Revision(icon.Id), Png2, [2, 2], "v2", "x", new JsonObject { ["v"] = 2 }, null, null);
        Assert.True(r.Ok);
        return (lib, root, icon.Id, r.Revision!);
    }

    [Fact]
    public void 前の版の書き込みが途中で失敗しても食い違った組を作らず前の版なしになる()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, rev2) = WithPrevious(book);
        // 前の版の json だけが書けない（png・source は先に書ける）
        Directory.CreateDirectory(Prev(root, id, ".json.tmp"));

        var r = lib.Replace(id, rev2, [3, 3, 3], [3], "v3", "x", null, null, null);

        Assert.False(r.Ok);
        Assert.Equal(ReplaceReason.Denied, r.Reason);
        // 本体は v2 のまま
        Assert.Equal(rev2, lib.Revision(id));
        // 前の版は、新旧の混ざった組を使わない：なし。戻そうとしても、断る（本体に食い違ったアイコンを入れない）
        Assert.False(lib.HasPrevious(id));
        Assert.DoesNotContain(id, lib.PreviousIds(lib.List()));
        var restore = lib.RestorePrevious(id, rev2);
        Assert.Equal(ReplaceReason.NotFound, restore.Reason);
        Assert.Equal(rev2, lib.Revision(id));
        // 障害がなくなれば、また上書きでき、前の版（v2）ができる
        Directory.Delete(Prev(root, id, ".json.tmp"));
        Assert.True(lib.Replace(id, rev2, [3, 3, 3], [3], "v3", "x", null, null, null).Ok);
        Assert.True(lib.HasPrevious(id));
        Assert.True(lib.RestorePrevious(id, lib.Revision(id)).Ok);
        Assert.Equal(Png2, lib.ReadPng(id));
    }

    [Fact]
    public void 世代の印の書き込みに失敗しても本体は変わらず前の版なしになる()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, rev2) = WithPrevious(book);
        Directory.CreateDirectory(Prev(root, id, ".gen.tmp"));

        var r = lib.Replace(id, rev2, [3], null, null, null, null, null, null);

        Assert.False(r.Ok);
        Assert.Equal(rev2, lib.Revision(id));
        Assert.False(lib.HasPrevious(id));
    }

    [Fact]
    public void 本体の書き込みが失敗したら本体も前の版も元に戻る()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, rev2) = WithPrevious(book);
        var prevBefore = File.ReadAllBytes(Prev(root, id, ".png"));
        // 本体の json だけが書けない（png・source は入れ替わったあとで、元に戻す）
        Directory.CreateDirectory(Path.Combine(root, id + ".json.tmp"));

        var r = lib.Replace(id, rev2, [3, 3], [3], "v3", "x", null, "新しい名前", null);

        Assert.False(r.Ok);
        Assert.Equal(ReplaceReason.Denied, r.Reason);
        Assert.Equal(rev2, lib.Revision(id));
        Assert.Equal(Png2, lib.ReadPng(id));
        // それまでの前の版（v1）が、失われずに残っている
        Assert.True(lib.HasPrevious(id));
        Assert.Equal(prevBefore, File.ReadAllBytes(Prev(root, id, ".png")));
        Directory.Delete(Path.Combine(root, id + ".json.tmp"));
        Assert.True(lib.RestorePrevious(id, rev2).Ok);
        Assert.Equal(Png, lib.ReadPng(id));
    }

    [Fact]
    public void 前の版に戻す途中で本体の書き込みが失敗したら元のまま()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, rev2) = WithPrevious(book);
        Directory.CreateDirectory(Path.Combine(root, id + ".json.tmp"));

        var r = lib.RestorePrevious(id, rev2);

        Assert.False(r.Ok);
        Assert.Equal(rev2, lib.Revision(id));
        Assert.True(lib.HasPrevious(id));
    }

    [Fact]
    public void 前の版に戻したあと前の版の入れ替えに失敗しても戻したこと自体は成功し食い違わない()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, rev2) = WithPrevious(book);
        Directory.CreateDirectory(Prev(root, id, ".gen.tmp"));

        var r = lib.RestorePrevious(id, rev2);

        Assert.True(r.Ok);
        Assert.Equal(Png, lib.ReadPng(id));
        Assert.Equal(r.Revision, lib.Revision(id));
        // 入れ替えられなかった前の版は、使わない（印がないので、なし）
        Assert.False(lib.HasPrevious(id));
    }

    [Fact]
    public void 前の版の3ファイルが食い違っていたら戻さない()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, rev2) = WithPrevious(book);
        File.WriteAllBytes(Prev(root, id, ".png"), [9, 9, 9]);

        Assert.False(lib.HasPrevious(id));
        Assert.Equal(ReplaceReason.NotFound, lib.RestorePrevious(id, rev2).Reason);
        Assert.Equal(rev2, lib.Revision(id));
    }

    [Fact]
    public void 旧版のDeleteで消えたアイコンの前の版は同じ名前で作り直したアイコンに付かない()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, _) = WithPrevious(book);
        // 旧版の Delete は、本体の 3 ファイルしか消さない
        foreach (var ext in new[] { ".json", ".png", ".source" })
        {
            File.Delete(Path.Combine(root, id + ext));
        }

        // 旧版の Add（前の版を消さない）の再現：同じ id で、別の作った日のアイコンを直接置く
        File.WriteAllText(Path.Combine(root, id + ".json"), "{\"id\":\"" + id + "\",\"name\":\"別物\",\"tags\":[],\"createdAt\":\"2030-05-06T07:08:09+00:00\"}");
        File.WriteAllBytes(Path.Combine(root, id + ".png"), [7, 7]);

        Assert.False(lib.HasPrevious(id));
        Assert.DoesNotContain(id, lib.PreviousIds(lib.List()));
        Assert.Equal(ReplaceReason.NotFound, lib.RestorePrevious(id, lib.Revision(id)).Reason);
        Assert.Equal(new byte[] { 7, 7 }, lib.ReadPng(id));
    }

    [Fact]
    public void 新しい版のAddは同じidの前の版と錠を消す()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, _) = WithPrevious(book);
        foreach (var ext in new[] { ".json", ".png", ".source" })
        {
            File.Delete(Path.Combine(root, id + ext));
        }

        var again = lib.Add("請求書", [], [5], null, null, null, null);

        Assert.Equal(id, again.Id);
        Assert.False(lib.HasPrevious(id));
        Assert.False(File.Exists(Prev(root, id, ".png")));
        Assert.False(File.Exists(Prev(root, id, ".gen")));
        Assert.False(File.Exists(Prev(root, id, ".lock")));
        Assert.Equal(ReplaceReason.NotFound, lib.RestorePrevious(id, lib.Revision(id)).Reason);
    }

    [Fact]
    public void 書き込みに失敗した一時ファイルは残さない()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, rev2) = WithPrevious(book);
        // 前の版の source の場所が空でないディレクトリ：一時ファイルは書けるが、入れ替えで失敗する
        File.Delete(Prev(root, id, ".source"));
        Directory.CreateDirectory(Prev(root, id, ".source"));
        File.WriteAllText(Path.Combine(Prev(root, id, ".source"), "x"), "x");

        var r = lib.Replace(id, rev2, [3], [3], "v3", "x", null, null, null);

        Assert.False(r.Ok);
        Assert.Empty(Directory.EnumerateFiles(Path.Combine(root, ".previous"), "*.tmp"));
    }

    [Fact]
    public void 保存先の確認は消えたルートを作り直さない()
    {
        using var book = new TestWorkbook();
        var lib = new IconLibrary(Path.Combine(book.BackupRoot, "gone"));

        var p = lib.Probe();

        Assert.False(p.Exists);
        Assert.False(p.Writable);
        Assert.False(Directory.Exists(lib.Root));
    }

    [Fact]
    public void 開いたときの中身とrevisionは同じ読み取りから作る()
    {
        using var book = new TestWorkbook();
        var (lib, _, id, rev2) = WithPrevious(book);

        var d = lib.ReadDetail(id)!;

        Assert.Equal(rev2, d.Revision);
        Assert.Equal(Png2, d.Png);
        Assert.Equal(new byte[] { 2, 2 }, d.Source);
        Assert.True(d.HasPrevious);
        Assert.Equal(id, d.Icon.Id);
        Assert.Null(lib.ReadDetail("nothing"));
    }

    [Fact]
    public void 更新と削除は書き込み中の錠が取れなければ待ってから断る()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, _) = WithPrevious(book);
        using var held = new FileStream(Prev(root, id, ".lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

        Assert.Throws<IOException>(() => lib.Update(id, "別名", null));
        Assert.Throws<IOException>(() => lib.Delete(id));
        Assert.Equal("請求書", lib.Get(id)!.Name);
        Assert.True(File.Exists(Path.Combine(root, id + ".png")));
    }

    [Fact]
    public void 削除すると世代の印も消える()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, _) = WithPrevious(book);

        lib.Delete(id);

        Assert.False(File.Exists(Prev(root, id, ".gen")));
        Assert.Empty(Directory.EnumerateFiles(Path.Combine(root, ".previous")));
    }

    [Fact]
    public void 前の版が使えるかの一覧用の判定は世代の印の作った日を見る()
    {
        using var book = new TestWorkbook();
        var (lib, root, id, _) = WithPrevious(book);
        Assert.Contains(id, lib.PreviousIds(lib.List()));

        // 印の作った日が本体と違えば（別のアイコンになった）、なし
        File.WriteAllText(Prev(root, id, ".gen"), new string('a', 64) + "\n2000-01-01T00:00:00.0000000+00:00");
        Assert.DoesNotContain(id, lib.PreviousIds(lib.List()));
    }
}
