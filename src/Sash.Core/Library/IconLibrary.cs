using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using static Sash.Core.Localization.Text;

namespace Sash.Core.Library;

/// <summary>ライブラリのアイコン 1 つ分の情報。</summary>
public sealed record LibraryIcon
{
    public required string Id { get; init; }

    public required string Name { get; init; }

    public IReadOnlyList<string> Tags { get; init; } = [];

    public DateTimeOffset CreatedAt { get; init; }

    /// <summary>元画像のファイル名（あれば加工し直せる）。</summary>
    public string? SourceName { get; init; }

    public string? SourceContentType { get; init; }

    /// <summary>アイコンエディタの加工設定（形は UI が決める）。</summary>
    public JsonObject? Options { get; init; }
}

/// <summary>上書き・前の版への復元の結果。Ok でなければ、何も書き換えていない（途中で失敗したときは元に戻してある）。</summary>
/// <param name="Ok">成功したか。</param>
/// <param name="Revision">成功したときの、書き込んだあとの revision。</param>
/// <param name="Reason">失敗の理由（<see cref="ReplaceReason"/>）。</param>
public sealed record ReplaceResult(bool Ok, string? Revision, string? Reason, bool Pending = false);

/// <summary>失敗の理由の文字列（UI と共通）。</summary>
public static class ReplaceReason
{
    /// <summary>開いたあとに、ほかの窓・ほかの人が先に変えた（revision の不一致）。</summary>
    public const string Conflict = "conflict";

    /// <summary>アイコンがない（消された）。</summary>
    public const string NotFound = "notFound";

    /// <summary>json が壊れていて、上書きの基にできない。</summary>
    public const string Broken = "broken";

    /// <summary>書き込む権限がない（読み取り専用の共有フォルダなど）。</summary>
    public const string Denied = "denied";

    /// <summary>保存先につながらない・途中で切れた。</summary>
    public const string Unreachable = "unreachable";

    /// <summary>パスが長すぎる（Windows の既定の上限）。</summary>
    public const string PathTooLong = "pathTooLong";

    /// <summary>前に止まった操作を回復できない（次の入口で、もう一度回復を試みる）。</summary>
    public const string Pending = "pending";

    /// <summary>ほかで書き込み中（錠が取れない）。待てば済む。</summary>
    public const string Busy = "busy";

    /// <summary>出口を選んだが、先に自動で回復済みだった（選んだ操作は行っていない）。</summary>
    public const string AlreadyResolved = "alreadyResolved";

    /// <summary>出口を使えない（journal が読めない・将来の版、退避が壊れている・ない、退避が journal の A と違う）。手で確かめてもらう。</summary>
    public const string NoExit = "noExit";

    /// <summary>外す版を、退避先（.quarantine）に残せなかった（空き・権限）。何も書き換えていない。</summary>
    public const string QuarantineFailed = "quarantineFailed";
}

/// <summary>開いたときのアイコンの中身（1 回の読み取りから作ったもの）と、その revision・前の版の有無。</summary>
public sealed record LibraryDetail(LibraryIcon Icon, byte[] Png, byte[]? Source, string Revision, bool HasPrevious, bool Pending = false, bool Busy = false, bool CanRestoreSaved = false);

/// <summary>保存先の状態（書き込めるか・共有フォルダか）。</summary>
public sealed record LibraryProbe(string Root, bool Exists, bool Writable, bool Network);

/// <summary>
/// アイコンライブラリ（仕様書 §6.4）。加工済みのアイコンを、元画像と加工設定ごとフォルダに保存する。
/// 共有フォルダに置いて複数人で使えるよう、1 つのアイコンを「id.json・id.png・id.source」の 3 ファイルで持ち、
/// 全体の目録ファイルは作らない（同時に書き込んでも壊れにくくするため）。
/// </summary>
public sealed partial class IconLibrary(string root)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    public string Root { get; } = root;

    public IReadOnlyList<LibraryIcon> List()
    {
        RecoverAll();
        var icons = Enumerate().ToList();
        icons.AddRange(Placeholders(icons));
        return icons.OrderByDescending(i => i.CreatedAt).ToList();
    }

    /// <summary>途中で止まった操作（journal）が残っているアイコンを、すべて回復する（一覧を開くとき）。</summary>
    private void RecoverAll()
    {
        if (!Directory.Exists(NextDir))
        {
            return;
        }

        try
        {
            foreach (var f in Directory.EnumerateFiles(NextDir, "*.journal").ToList())
            {
                var id = Path.GetFileNameWithoutExtension(f);
                if (IsValidId(id))
                {
                    EnsureRecovered(id);
                }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // 数えられなければ、回復は次の入口に回す
        }
    }

    /// <summary>登録されているアイコンの数（List と同じ数え方。PNG の中身は読まない）。UI が「空か」だけを知りたいときに使う。</summary>
    public int Count()
    {
        var icons = Enumerate().ToList();
        return icons.Count + Placeholders(icons).Count;
    }

    /// <summary>
    /// json が壊れた回復待ちのアイコンも、一覧から消さない（消えると、利用者が回復も削除もできない）。名前は id の仮の項目にする。
    /// 件数（Count）にも数える（これだけのとき、「ライブラリから選ぶ」が無効にならない）。
    /// </summary>
    private List<LibraryIcon> Placeholders(IReadOnlyList<LibraryIcon> listed)
    {
        var seen = listed.Select(i => i.Id).ToHashSet(StringComparer.Ordinal);
        return PreparingIds().Where(id => !seen.Contains(id) && File.Exists(MetaPath(id)) && File.Exists(PngPath(id))).Select(id => new LibraryIcon { Id = id, Name = id }).ToList();
    }

    private IEnumerable<LibraryIcon> Enumerate()
    {
        if (!Directory.Exists(Root))
        {
            yield break;
        }

        foreach (var file in Directory.EnumerateFiles(Root, "*.json"))
        {
            LibraryIcon? icon;
            try
            {
                icon = JsonSerializer.Deserialize<LibraryIcon>(File.ReadAllText(file), Json);
            }
            catch (Exception ex) when (ex is JsonException or IOException or UnauthorizedAccessException)
            {
                // 壊れたファイルや書き込み途中のファイルは飛ばす
                continue;
            }

            // id は json の中身なので信用しない。パスとして危ないものは飛ばす
            if (icon is not null && IsValidId(icon.Id) && File.Exists(PngPath(icon.Id)))
            {
                yield return icon;
            }
        }
    }

    public LibraryIcon? Get(string id)
    {
        if (IsValidId(id))
        {
            EnsureRecovered(id);
        }

        return GetRaw(id);
    }

    private LibraryIcon? GetRaw(string id) => IsValidId(id) && File.Exists(MetaPath(id))
        ? JsonSerializer.Deserialize<LibraryIcon>(File.ReadAllText(MetaPath(id)), Json)
        : null;

    public byte[] ReadPng(string id) => File.ReadAllBytes(PngPath(Checked(id)));

    public byte[]? ReadSource(string id) => File.Exists(SourcePath(Checked(id))) ? File.ReadAllBytes(SourcePath(id)) : null;

    /// <summary>保存する。id は名前から作り、重なれば連番を付ける。</summary>
    public LibraryIcon Add(string name, IReadOnlyList<string> tags, byte[] png, byte[]? source, string? sourceName, string? sourceContentType, JsonObject? options, TimeProvider? time = null)
    {
        Directory.CreateDirectory(Root);
        var baseId = Slug(name);
        var id = baseId;
        for (var n = 2; File.Exists(MetaPath(id)); n++)
        {
            // 連番を足しても上限を超えないよう、元の部分を削ってから付ける。削った末尾に空白や「.」が残ると
            // Windows がファイル名から黙って落とし、id とファイル名が食い違うので、もう一度落としておく
            var suffix = $"-{n}";
            var head = TrimId(baseId.Length + suffix.Length > MaxSlugLength ? baseId[..(MaxSlugLength - suffix.Length)] : baseId);
            id = (head.Length == 0 ? "icon" : head) + suffix;
        }

        var icon = new LibraryIcon
        {
            Id = id,
            Name = string.IsNullOrWhiteSpace(name) ? id : name.Trim(),
            Tags = NormalizeTags(tags),
            CreatedAt = (time ?? TimeProvider.System).GetUtcNow(),
            SourceName = source is null ? null : sourceName,
            SourceContentType = source is null ? null : sourceContentType,
            Options = options,
        };

        // 同じ名前で作り直したアイコンに、消えたアイコンの前の版がくっつかないよう、その id の前の版と錠を消す
        // （旧版の Delete は本体の 3 ファイルしか消さないので、残っていることがある。残っていても、作った日が違うので、前の版としては使わない）
        // （止まった保存の退避が有効なら、消す前に .quarantine へ残す：規則 N）
        KeepBeforeDropOrExplain(id, null);
        DeletePreviousFiles(id);

        // 画像を先に書き、最後に目録（json）を書く。途中で失敗しても一覧には出ない
        File.WriteAllBytes(PngPath(id), png);
        if (source is not null)
        {
            File.WriteAllBytes(SourcePath(id), source);
        }

        WriteMeta(icon);
        return icon;
    }

    public LibraryIcon Update(string id, string? name, IReadOnlyList<string>? tags)
    {
        // 新しい版の Replace・RestorePrevious と同じ錠を取る（読んでから書くまでの間に、上書きが入って消えないように）。旧版の Update は錠を取らない
        using var guard = TakeLockIfPresent(id);
        if (guard is not null && RecoverLocked(id) == Recovery.Pending)
        {
            throw new IOException(L($"アイコン {id} の前回の保存が途中で止まっていて、回復できません。", $"The last save of icon {id} stopped halfway and could not be recovered."));
        }

        var icon = GetRaw(id) ?? throw new FileNotFoundException(L($"アイコン {id} が見つかりません。", $"Icon {id} was not found."));
        var next = icon with
        {
            Name = string.IsNullOrWhiteSpace(name) ? icon.Name : name.Trim(),
            Tags = tags is null ? icon.Tags : NormalizeTags(tags),
        };
        WriteMeta(next);
        return next;
    }

    public void Delete(string id)
    {
        Checked(id);
        using (TakeLockIfPresent(id))
        {
            // 規則 N：止まった保存の途中（journal と有効な退避がある）で消すとき、A（と、他に複製のない本体）は、消す前に .quarantine へ残す
            KeepBeforeDropOrExplain(id, Read(LivePaths(id)));
            foreach (var p in new[] { MetaPath(id), PngPath(id), SourcePath(id) })
            {
                if (File.Exists(p))
                {
                    File.Delete(p);
                }
            }

            // 上書き前の版も消す（旧版の Delete はここまで消さないが、残っても一覧には出ない）
            DeletePreviousFiles(id, includeLock: false);
        }

        // 錠は、使い終えたあとで消す（アイコンがなくなったので、取り合う相手もいない）
        try
        {
            File.Delete(LockPath(id));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // 錠が消せなくても、一覧には出ない
        }
    }

    /// <summary>
    /// 止まった保存（journal）が残っていて、退避が有効なとき、前の版・退避を消す前に、退避の A を .quarantine へ残す（規則 N）。
    /// A は、退避の 3 ファイルを <b>名前の変更（File.Move）で移す</b>（同じボリュームなので空きを使わない。空きがなくても残せる）。
    /// live が渡されたときは、本体（他に同じ revision の複製がなければ）も残す（こちらは複製。本体はこのあと消えるが、移すと途中で落ちたとき本体が欠ける）。
    /// journal が読めなくても、有効な退避があれば残す。残せなければ <see cref="QuarantineException"/>（消さずに失敗する）。
    /// </summary>
    private void KeepBeforeDrop(string id, Snapshot? live)
    {
        if (!File.Exists(NextPath(id, ".journal")) || ValidNext(id) is not { } next)
        {
            return;
        }

        var revA = RevisionOf(next.Snap);
        MoveToQuarantine(id, next.Snap);
        if (live is { Json: not null, Png: not null } && RevisionOf(live) != revA)
        {
            var created = ReadJournal(id).Dto?.Created;
            var prev = created is null ? null : ValidPrevious(id, created);
            if (prev is null || RevisionOf(prev) != RevisionOf(live))
            {
                Quarantine(id, live);
            }
        }
    }

    /// <summary>削除・作成の入口から呼ぶ：残せなければ、何も消さずに、利用者に分かる言葉（フォルダ・確かめること・もう一度できること）で断る。</summary>
    private void KeepBeforeDropOrExplain(string id, Snapshot? live)
    {
        try
        {
            KeepBeforeDrop(id, live);
        }
        catch (QuarantineException ex)
        {
            throw new UserFacingException(
                L($"何も消していません。{ex.Message} 空きを作るか権限を直してから、もう一度やり直してください。", $"Nothing was deleted. {ex.Message} Free some space or fix the permissions, and try again."), ex);
        }
    }

    private void DeletePreviousFiles(string id, bool includeLock = true)
    {
        var paths = new List<string> { PrevPath(id, ".json"), PrevPath(id, ".png"), PrevPath(id, ".source"), GenPath(id), NextPath(id, ".json"), NextPath(id, ".png"), NextPath(id, ".source"), NextPath(id, ".gen"), NextPath(id, ".journal") };
        if (includeLock)
        {
            paths.Add(LockPath(id));
        }

        foreach (var p in paths)
        {
            try
            {
                if (File.Exists(p))
                {
                    File.Delete(p);
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // 前の版が消せなくても、アイコン本体の操作は続ける
            }
        }
    }

    /// <summary>前の版のフォルダがあるときだけ錠を取る（Update・Delete 用。ないなら、上書きが走っていない）。取れなければ、書き込み中として例外。</summary>
    private FileStream? TakeLockIfPresent(string id)
    {
        Checked(id);
        if (!Directory.Exists(PreviousDir))
        {
            return null;
        }

        return AcquireLock(id) ?? throw new IOException(L($"アイコン {id} は、ほかで書き込み中です。しばらくしてからやり直してください。", $"Icon {id} is being written elsewhere. Try again in a moment."));
    }

    // ---- 上書き保存（SPEC §26.1） ----
    //
    // 不変条件：どの段階で I/O が失敗しても、プロセスが落ちても、「操作の前の現在の版 A」の完全な複製が、本体か、退避（.previous\.next）か、
    // 前の版のどれかに必ず残る。成功すれば 本体＝新しい版 B・前の版＝A、失敗すれば 本体＝A・前の版＝呼ぶ前の P。ロールバック自体が失敗したときは、
    // 回復に必要な退避と journal を消さずに残し、次の入口（開く・一覧・上書き・戻す・更新）で自動回復する。混ざった組が、有効に見えることはない。
    //   1. 退避：.previous\.next\<id>.* に A の完全な複製を書く（印を最後に）。前の版 P には触らない。
    //   2. journal：.previous\.next\<id>.journal に「操作・A の revision・B の revision」を書く。
    //   3. 本体の入れ替え（png → source → json）。失敗したら、A から本体を戻す。戻せたら退避と journal を消して失敗として返す。戻せなければ残す。
    //   4. 成功したら、退避を前の版へ昇格する（3 ファイルを書いてから、印を最後に）。失敗しても退避と journal は残り、次の入口で昇格をやり直す。
    //   5. 退避と journal を消す。

    /// <summary>1 つのアイコンの 3 つのファイルの中身（ないものは null）。</summary>
    internal sealed record Snapshot(byte[]? Json, byte[]? Png, byte[]? Source);

    /// <summary>テスト用：I/O の各段階の直前に呼ばれる。IOException を投げるとその段階の失敗、それ以外の例外を投げると、その段階の前でプロセスが落ちたことを再現できる。</summary>
    internal Action<string>? Fault { get; set; }

    private void Step(string name) => Fault?.Invoke(name);

    /// <summary>
    /// json・png・source の 3 つのファイルの中身から作る SHA-256（16 進）。ないファイルは空として数える。
    /// json に項目を足さずに「開いたあとに変わったか」を見分けるためのもの。旧版が名前やタグを書き換えても変わる。
    /// </summary>
    public string Revision(string id) => RevisionOf(Read(LivePaths(Checked(id))));

    private static string RevisionOf(Snapshot s) => RevisionOfHashes(Sha(s.Json), Sha(s.Png), Sha(s.Source));

    private static string RevisionOfHashes(string json, string png, string source) =>
        Convert.ToHexString(SHA256.HashData(System.Text.Encoding.ASCII.GetBytes($"{json}|{png}|{source}"))).ToLowerInvariant();

    private static string Sha(byte[]? b) => Convert.ToHexString(SHA256.HashData(b ?? [])).ToLowerInvariant();

    /// <summary>
    /// 上書き前の版が、今のアイコンの前の版として使えるか：3 ファイルがそろい、同じ世代の印（<c>.gen</c>）と一致し、本体と同じアイコンのもの
    /// （作った日が同じ）であること。書き込みの途中で失敗した版・消したアイコンの前の版・作り直したアイコンの前の版は「なし」になる。
    /// </summary>
    public bool HasPrevious(string id)
    {
        Checked(id);
        EnsureRecovered(id);
        LibraryIcon? live;
        try
        {
            live = GetRaw(id);
        }
        catch (JsonException)
        {
            return false;
        }

        return live is not null && ValidPrevious(id, live.CreatedAt) is not null;
    }

    /// <summary>
    /// 前の版が使える id の集まり（一覧用）。共有フォルダでアイコンごとに問い合わせずに済むよう、.previous を 1 回列挙して、世代の印のあるものだけ、
    /// 印の中の作った日を一覧の icons と照らす（3 ファイルのハッシュ照合は、実際に戻すときに行う）。
    /// </summary>
    public HashSet<string> PreviousIds(IEnumerable<LibraryIcon> icons)
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        if (!Directory.Exists(PreviousDir))
        {
            return set;
        }

        HashSet<string> gens;
        try
        {
            gens = Directory.EnumerateFiles(PreviousDir, "*.gen").Select(f => Path.GetFileNameWithoutExtension(f)).ToHashSet(StringComparer.Ordinal);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return set;
        }

        foreach (var icon in icons)
        {
            if (!gens.Contains(icon.Id) || !IsValidId(icon.Id))
            {
                continue;
            }

            try
            {
                var gen = ParseGen(File.ReadAllText(GenPath(icon.Id)));
                if (gen is not null && gen.Value.CreatedAt == CreatedText(icon.CreatedAt) && File.Exists(PrevPath(icon.Id, ".json")) && File.Exists(PrevPath(icon.Id, ".png")))
                {
                    set.Add(icon.Id);
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // 読めなければ、前の版はないものとして扱う
            }
        }

        return set;
    }

    private string GenPath(string id) => PrevPath(id, ".gen");

    private static string CreatedText(DateTimeOffset createdAt) => createdAt.ToString("O", System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>世代の印：1 行目＝その版の 3 ファイルの revision、2 行目＝そのアイコンの作った日、3 行目＝世代番号（前の版を書くたびに 1 増える）。</summary>
    private static string GenText(Snapshot s, DateTimeOffset createdAt, long number) => GenText(RevisionOf(s), CreatedText(createdAt), number);

    private static string GenText(string revision, string created, long number) => $"{revision}\n{created}\n{number}";

    private readonly record struct Gen(string Revision, string CreatedAt, long Number);

    private static Gen? ParseGen(string? text)
    {
        var lines = (text ?? string.Empty).Split('\n');
        return lines.Length == 3 && lines[0].Length == 64 && lines[1].Length > 0 && long.TryParse(lines[2].Trim(), out var n) ? new Gen(lines[0], lines[1].TrimEnd('\r'), n) : null;
    }

    private Gen? ReadGen(string path)
    {
        try
        {
            return File.Exists(path) ? ParseGen(File.ReadAllText(path)) : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    /// <summary>使える前の版（なければ null）。3 ファイルのハッシュが世代の印と一致し、作った日が本体のものと同じときだけ。</summary>
    private Snapshot? ValidPrevious(string id, DateTimeOffset liveCreatedAt) => ValidPrevious(id, CreatedText(liveCreatedAt));

    /// <summary>前の版の json が読めて、id と作った日がこのアイコンのものであることも確かめる（読めない json・別のアイコンの json は、前の版にならない）。</summary>
    private Snapshot? ValidPrevious(string id, string created)
    {
        var gen = ReadGen(GenPath(id));
        if (gen is null || gen.Value.CreatedAt != created)
        {
            return null;
        }

        var prev = Read(PreviousPaths(id));
        return prev.Json is not null && prev.Png is not null && RevisionOf(prev) == gen.Value.Revision && IsThisIcon(prev, id, created) ? prev : null;
    }

    /// <summary>json が読めて、id と作った日がこのアイコンのものか。</summary>
    private static bool IsThisIcon(Snapshot s, string id, string created)
    {
        try
        {
            var icon = JsonSerializer.Deserialize<LibraryIcon>(s.Json ?? [], Json);
            return icon is not null && icon.Id == id && CreatedText(icon.CreatedAt) == created;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private string QuarantineDir => Path.Combine(PreviousDir, ".quarantine");

    private string QuarantinePath(string id, string tag, string ext) => Path.Combine(QuarantineDir, $"{id}.{tag}{ext}");

    /// <summary>
    /// 規則 N（消さない）：本体から外す版は、同じ revision の複製が他になければ、ここへ残す。名前は中身で決める
    /// （.previous\.quarantine\&lt;id&gt;.&lt;revision の先頭 16 桁&gt;.*）。3 ファイルは、ディスクへ書き出して（durable）から、
    /// 完全さの印（.ok、revision を書く）を最後に書く。印がすでにあっても、3 ファイルから revision を計算し直して、印と合うときだけ「ある」とする
    /// （合わなければ不完全として書き直す）。別の revision の完全な版がすでにあれば、上書きせず失敗する。
    /// 一覧には出ない。削除でも消さない。UI から開く場所ではなく、手で取り出す場所。
    /// </summary>
    private void Quarantine(string id, Snapshot snap)
    {
        try
        {
            QuarantineCore(id, snap, move: false);
        }
        catch (Exception ex) when (ex is IOException and not QuarantineException or UnauthorizedAccessException)
        {
            throw QuarantineFailed(ex);
        }
    }

    /// <summary>退避（.next）の 3 ファイルを、名前の変更で .quarantine へ移す。途中で失敗したら、移した分を戻してから失敗にする。</summary>
    private void MoveToQuarantine(string id, Snapshot snap)
    {
        var moved = new List<(string From, string To)>();
        try
        {
            QuarantineCore(id, snap, move: true, moved);
        }
        catch (Exception ex) when (ex is IOException and not QuarantineException or UnauthorizedAccessException)
        {
            foreach (var (from, to) in Enumerable.Reverse(moved))
            {
                try
                {
                    File.Move(to, from, overwrite: true);
                }
                catch (Exception back) when (back is IOException or UnauthorizedAccessException)
                {
                    // 戻せなければ、移した先（.quarantine）に残る
                }
            }

            throw QuarantineFailed(ex);
        }
    }

    private QuarantineException QuarantineFailed(Exception inner) => new(
        L($"退避先に残せませんでした。次のフォルダの空きと権限を確かめてください：{QuarantineDir}", $"Could not keep a copy in the quarantine folder. Check the free space and permissions of: {QuarantineDir}"), inner);

    private void QuarantineCore(string id, Snapshot snap, bool move, List<(string From, string To)>? moved = null)
    {
        var rev = RevisionOf(snap);
        var tag = rev[..16];
        Step("q.dir");
        Directory.CreateDirectory(QuarantineDir);
        var ok = QuarantinePath(id, tag, ".ok");
        if (File.Exists(ok))
        {
            var okRev = File.ReadAllText(ok);
            var stored = new Snapshot(ReadOrNull(QuarantinePath(id, tag, ".json")), ReadOrNull(QuarantinePath(id, tag, ".png")), ReadOrNull(QuarantinePath(id, tag, ".source")));
            if (RevisionOf(stored) == okRev)
            {
                // 完全な版がある：同じ版なら書かない。別の版（先頭が同じ）なら、上書きしない
                if (okRev == rev)
                {
                    return;
                }

                throw new IOException(L("退避先に、先頭が同じ別の版があります。", "A different version with the same prefix already exists in the quarantine."));
            }

            // 合わない古い印は、書き直す前に消す（書き直しの途中で落ちたとき、印だけが残って「ある」と数えられないように）
            Step("q.ok.delete");
            File.Delete(ok);
        }

        if (move)
        {
            foreach (var ext in new[] { ".png", ".source", ".json" })
            {
                var from = NextPath(id, ext);
                var to = QuarantinePath(id, tag, ext);
                Step("q" + ext);
                if (File.Exists(from))
                {
                    File.Move(from, to, overwrite: true);
                    moved!.Add((from, to));
                    TryFlush(to);
                }
                else if (File.Exists(to))
                {
                    File.Delete(to);
                }
            }

            var check = new Snapshot(ReadOrNull(QuarantinePath(id, tag, ".json")), ReadOrNull(QuarantinePath(id, tag, ".png")), ReadOrNull(QuarantinePath(id, tag, ".source")));
            if (RevisionOf(check) != rev)
            {
                throw new IOException(L("移した退避の中身が合いません。", "The moved copy does not match."));
            }
        }
        else
        {
            Put("q.png", QuarantinePath(id, tag, ".png"), snap.Png, durable: true);
            Put("q.source", QuarantinePath(id, tag, ".source"), snap.Source, durable: true);
            Put("q.json", QuarantinePath(id, tag, ".json"), snap.Json, durable: true);
        }

        Put("q.ok", ok, System.Text.Encoding.ASCII.GetBytes(rev), durable: true);
    }

    /// <summary>退避先（.quarantine）に残せなかった。メッセージは日本語・英語で、フォルダと確かめることを示す（.NET の生のメッセージは出さない）。</summary>
    public sealed class QuarantineException(string message, Exception inner) : IOException(message, inner);

    /// <summary>
    /// 有効の印（.gen）を書く。規則 V は、呼び出し側の作りで守る（.gen を書く 2 か所は、どちらも journal の A・B と同じ revision の組しか渡さない）。
    /// ここでの確認は、作りを間違えたときの最後の砦（記録済みの版でなければ、書かずに例外）。
    /// </summary>
    private static void RequireKnown(Snapshot s, ISet<string> known)
    {
        if (!known.Contains(RevisionOf(s)))
        {
            throw new InvalidOperationException("記録されていない版に、有効の印は書けません。");
        }
    }

    internal void PutGen(string step, string path, Snapshot s, string genText, ISet<string> known, bool durable = false)
    {
        RequireKnown(s, known);
        Put(step, path, System.Text.Encoding.UTF8.GetBytes(genText), durable);
    }

    /// <summary>退避が完全か（3 ファイルのハッシュが印と一致）。完全なら、その中身と印。</summary>
    private (Snapshot Snap, Gen Gen)? ValidNext(string id)
    {
        var gen = ReadGen(NextPath(id, ".gen"));
        if (gen is null)
        {
            return null;
        }

        var snap = Read(NextPaths(id));
        return snap.Json is not null && snap.Png is not null && RevisionOf(snap) == gen.Value.Revision ? (snap, gen.Value) : null;
    }

    /// <summary>開いたときの中身と revision を、同じ 1 回の読み取りから作る（中身と revision が別の時点のものにならない）。ないときは null。回復が必要で、できなければ Pending。</summary>
    public LibraryDetail? ReadDetail(string id)
    {
        Checked(id);
        var recovery = EnsureRecovered(id);
        var snap = Read(LivePaths(id));
        if (snap.Json is null)
        {
            return null;
        }

        // 回復待ち・ほかで保存中のときは、json が壊れていても例外にせず、状態（pending・busy・canRestoreSaved）を返す（UI が出口か案内を出せるように）
        var unsettled = recovery is Recovery.Pending or Recovery.Busy;
        LibraryIcon? icon;
        try
        {
            icon = JsonSerializer.Deserialize<LibraryIcon>(snap.Json, Json);
        }
        catch (JsonException) when (unsettled)
        {
            icon = null;
        }

        if (icon is null || !IsValidId(icon.Id))
        {
            if (!unsettled)
            {
                return null;
            }

            icon = new LibraryIcon { Id = id, Name = id };
        }

        var png = snap.Png ?? (unsettled ? [] : throw new FileNotFoundException(L($"アイコン {id} の画像が見つかりません。", $"The image of icon {id} was not found.")));
        return new LibraryDetail(icon, png, snap.Source, RevisionOf(snap), recovery is not (Recovery.Pending or Recovery.Busy) && ValidPrevious(id, icon.CreatedAt) is not null, recovery == Recovery.Pending, recovery == Recovery.Busy, recovery == Recovery.Pending && RestorableNext(id) is not null);
    }

    /// <summary>
    /// 上書きする。expectedRevision（開いたときの <see cref="Revision"/>）が今と違えば、何も書かずに conflict を返す。
    /// 手順は上の不変条件のとおり。Ok でないときは、本体も前の版も呼ぶ前のまま（ロールバックまで失敗したときは Pending＝次の入口で自動回復）。
    /// Id と CreatedAt は変えない（一覧の並びは作った日のまま）。名前とタグは、渡されたときだけ変える。
    /// </summary>
    public ReplaceResult Replace(string id, string expectedRevision, byte[] png, byte[]? source, string? sourceName, string? sourceContentType, JsonObject? options, string? name, IReadOnlyList<string>? tags)
    {
        return Guarded(id, () =>
        {
            var current = Read(LivePaths(id));
            if (!string.Equals(RevisionOf(current), expectedRevision, StringComparison.Ordinal))
            {
                return Fail(ReplaceReason.Conflict);
            }

            LibraryIcon? icon;
            try
            {
                icon = JsonSerializer.Deserialize<LibraryIcon>(current.Json ?? [], Json);
            }
            catch (JsonException)
            {
                icon = null;
            }

            if (icon is null || !string.Equals(icon.Id, id, StringComparison.Ordinal))
            {
                return Fail(ReplaceReason.Broken);
            }

            var next = icon with
            {
                Name = string.IsNullOrWhiteSpace(name) ? icon.Name : name.Trim(),
                Tags = tags is null ? icon.Tags : NormalizeTags(tags),
                SourceName = source is null ? null : sourceName,
                SourceContentType = source is null ? null : sourceContentType,
                Options = options,
            };
            var after = new Snapshot(System.Text.Encoding.UTF8.GetBytes(JsonSerializer.Serialize(next, Json)), png, source);
            return Swap(id, "replace", current, icon.CreatedAt, after);
        });
    }

    /// <summary>
    /// 前の版に戻す。今の版と前の版を入れ替えるので、もう一度呼ぶと、戻す前の版に戻る。
    /// expectedRevision は <see cref="Replace"/> と同じ。上書きと同じ手順（退避・journal・昇格）で行う。
    /// </summary>
    public ReplaceResult RestorePrevious(string id, string expectedRevision)
    {
        return Guarded(id, () =>
        {
            var current = Read(LivePaths(id));
            if (!string.Equals(RevisionOf(current), expectedRevision, StringComparison.Ordinal))
            {
                return Fail(ReplaceReason.Conflict);
            }

            LibraryIcon? liveIcon;
            try
            {
                liveIcon = JsonSerializer.Deserialize<LibraryIcon>(current.Json ?? [], Json);
            }
            catch (JsonException)
            {
                liveIcon = null;
            }

            if (liveIcon is null)
            {
                return Fail(ReplaceReason.Broken);
            }

            // 前の版は、3 ファイルが同じ世代で、本体と同じアイコンのものだけ使う（食い違った組・消したアイコンの前の版を、本体に入れない）
            var previous = ValidPrevious(id, liveIcon.CreatedAt);
            if (previous is null)
            {
                return Fail(ReplaceReason.NotFound);
            }

            return Swap(id, "restore", current, liveIcon.CreatedAt, previous);
        });
    }

    /// <summary>本体を A（current）から B（after）へ入れ替え、成功したら A を前の版にする（手順は上のとおり）。</summary>
    private ReplaceResult Swap(string id, string op, Snapshot a, DateTimeOffset createdAt, Snapshot b)
    {
        var number = (ReadGen(GenPath(id))?.Number ?? 0) + 1;
        var genText = GenText(a, createdAt, number);

        // 1・2. 退避と journal（本体・前の版には触らない。失敗したら、退避を片づけて中止）
        try
        {
            Step("next.dir");
            Directory.CreateDirectory(NextDir);
            PutSet("next", NextPaths(id), a, durable: true);
            PutGen("next.gen", NextPath(id, ".gen"), a, genText, new HashSet<string> { RevisionOf(a), RevisionOf(b) }, durable: true);
            Put("journal.write", NextPath(id, ".journal"), System.Text.Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new JournalDto(1, op, HashesOf(a), HashesOf(b), CreatedText(createdAt), number), JournalJson)), durable: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            DropStaging(id);
            throw;
        }

        // 3. 本体の入れ替え
        try
        {
            PutSet("live", LivePaths(id), b);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            if (RollbackLive(id, a))
            {
                DropStaging(id);
                throw;
            }

            // 戻せなかった：退避と journal を残し（A の完全な複製）、次の入口で自動回復する。前の版には触らない
            throw new RecoveryPendingException(ex);
        }

        // 4・5. 昇格と片づけ。失敗しても、本体は B になっていて、A は退避に残る（成功として返し、次の入口で昇格をやり直す）
        var pending = false;
        try
        {
            PromoteFrom(id, a, genText, new HashSet<string> { RevisionOf(a), RevisionOf(b) });
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            pending = true;
        }

        return new ReplaceResult(true, RevisionOf(b), null, pending);
    }

    /// <summary>退避（A）を前の版にする：3 ファイルを書いてから、印を最後に書く。そのあと退避と journal を消す（消せなくても、次の回復で片づく）。</summary>
    private void PromoteFrom(string id, Snapshot a, string genText, ISet<string> known)
    {
        // 印の確認は、前の版の 3 ファイルを書く前にする（確認に落ちるなら、前の版には 1 バイトも書かない）
        RequireKnown(a, known);
        PutSet("prev", PreviousPaths(id), a);
        PutGen("prev.gen", GenPath(id), a, genText, known);
        DropStaging(id);
    }

    /// <summary>失敗した入れ替えを、A から本体を書き戻して元に戻す。戻せたか。</summary>
    private bool RollbackLive(string id, Snapshot a)
    {
        try
        {
            PutSet("rb", LivePaths(id), a);
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    /// <summary>退避と journal を消す（best effort。journal は最後）。</summary>
    private bool DropStaging(string id, bool journalFirst = false)
    {
        // 退避を消す前に、本体と前の版が、電源が落ちても残るよう書き出す（失敗しても、警告扱いで続ける：退避が消えるのは、書き出せたとき以外もありうる点は SPEC に書いた）
        foreach (var path in new[] { MetaPath(id), PngPath(id), SourcePath(id), PrevPath(id, ".json"), PrevPath(id, ".png"), PrevPath(id, ".source"), GenPath(id) })
        {
            TryFlush(path);
        }

        var order = new[] { ("cleanup.png", NextPath(id, ".png")), ("cleanup.source", NextPath(id, ".source")), ("cleanup.json", NextPath(id, ".json")), ("cleanup.gen", NextPath(id, ".gen")), ("journal.delete", NextPath(id, ".journal")) };
        if (journalFirst)
        {
            // journal を先に消す：途中で落ちても、journal のない孤立した .next が残るだけで、回復待ちにならない
            order = [order[4], .. order[..4]];
        }

        foreach (var (step, path) in order)
        {
            try
            {
                Step(step);
                if (File.Exists(path))
                {
                    File.Delete(path);
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                if (journalFirst && path == NextPath(id, ".journal"))
                {
                    // journal を消せなかったら、退避には触らない（journal が残るのに退避だけ消えると、回復待ちで出口がなくなる）。失敗として返す
                    return false;
                }

                // 消せなくても、journal が残れば、次の入口の回復が片づける
            }
        }

        return true;
    }

    /// <summary>ファイルをディスクへ書き出す（Flush(true)）。できない環境・共有違反は無視する（書き出しは、念のためのもの）。</summary>
    private static void TryFlush(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                using var fs = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
                fs.Flush(true);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or NotSupportedException)
        {
            // 書き出せなくても、上書きは続ける
        }
    }

    // ---- 回復 ----

    private enum Recovery
    {
        None,
        Recovered,
        /// <summary>回復できない（journal・退避・本体のどれかが、安全に片づけられる状態でない）。本体には触らない。</summary>
        Pending,
        /// <summary>ほかで書き込み中（錠が取れない）。回復できないのではなく、待てば済む。</summary>
        Busy,
    }

    /// <summary>
    /// 回復が要るか（journal があるか）。あれば錠を取って回復する。ほかで書き込み中（錠が短い待ちで取れない）なら Busy（回復できないのではなく、
    /// 待てば済む）、回復できなければ Pending。読む側が長く止まらないよう、待つのは短い間だけ。
    /// </summary>
    private Recovery EnsureRecovered(string id)
    {
        if (!File.Exists(NextPath(id, ".journal")))
        {
            return Recovery.None;
        }

        try
        {
            using var guard = AcquireLock(id, attempts: 4);
            return guard is null ? Recovery.Busy : RecoverLocked(id);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return Recovery.Pending;
        }
    }

    /// <summary>journal の中身。1 行の JSON（版つき）。将来の版が項目を足しても読める。</summary>
    private sealed record JournalDto(int V, string Op, FileHashes A, FileHashes B, string Created, long Gen);

    /// <summary>1 つの版の 3 ファイルのハッシュ（json・png・source）。</summary>
    private sealed record FileHashes(string J, string P, string S, string C);

    private static readonly JsonSerializerOptions JournalJson = new(JsonSerializerDefaults.Web);

    private static FileHashes HashesOf(Snapshot s) => new(Sha(s.Json), Sha(s.Png), Sha(s.Source), CoreHash(s.Json));

    /// <summary>
    /// json から名前とタグを除いたもののハッシュ（読めなければ空）。旧版の Update は、名前とタグだけを書き換えるので、
    /// 本体の json が「A のもの」か「B のもの」かを、旧版の名前変更をまたいで見分けるのに使う（画像・options・元画像の名前などは変わらない）。
    /// </summary>
    private static string CoreHash(byte[]? json)
    {
        try
        {
            var icon = JsonSerializer.Deserialize<LibraryIcon>(json ?? [], Json);
            return icon is null ? string.Empty : Sha(System.Text.Encoding.UTF8.GetBytes(JsonSerializer.Serialize(icon with { Name = string.Empty, Tags = [] }, Json)));
        }
        catch (JsonException)
        {
            return string.Empty;
        }
    }

    private enum JournalKind
    {
        Ok,
        /// <summary>読めない・壊れている・でたらめ。</summary>
        Unreadable,
        /// <summary>将来の版の形式。触らない。</summary>
        Newer,
    }

    private (JournalKind Kind, JournalDto? Dto) ReadJournal(string id)
    {
        try
        {
            var dto = JsonSerializer.Deserialize<JournalDto>(File.ReadAllText(NextPath(id, ".journal")), JournalJson);
            if (dto is null)
            {
                return (JournalKind.Unreadable, null);
            }

            if (dto.V > 1)
            {
                return (JournalKind.Newer, null);
            }

            return dto.V == 1 && dto.A is { J.Length: 64, P.Length: 64, S.Length: 64, C: not null } && dto.B is { J.Length: 64, P.Length: 64, S.Length: 64, C: not null } && !string.IsNullOrEmpty(dto.Created)
                ? (JournalKind.Ok, dto)
                : (JournalKind.Unreadable, null);
        }
        catch (JsonException)
        {
            return (JournalKind.Unreadable, null);
        }
    }

    /// <summary>
    /// journal から、途中で止まった操作を片づける（錠を取った中で）。journal には、A（操作の前）と B（入れ替え後）の、ファイルごとのハッシュと、
    /// アイコンの作った日がある。旧版（錠を取らない）が、止まったあとの本体を書き換えていることがあるので、本体を、次の順で判定する：
    ///   1. 本体の json がない → 別の手で消された。復活させず、前の版と退避を片づける。
    ///   2. 作った日が A と違う → 同じ名前で作り直された別のアイコン。本体には触らず、退避と journal だけ片づける。
    ///   3. png・source が B と一致する（json は B か、旧版が名前などを変えたもの）→ 入れ替えは済んでいる。昇格だけをやり直す（本体は触らない）。
    ///      ただし json が A のままなら、入れ替えの途中なので、4・5 へ。
    ///   4. png・source が A と一致する → 入れ替えは始まっていない（または戻し済み）。本体は触らず、退避だけ消す（旧版の名前変更は保つ）。
    ///   5. 3 ファイルがそれぞれ A か B と一致する（混ざった組）→ 退避の A から本体を戻す。
    ///   6. どれでもない → 何も書かずに Pending（A の退避と journal は残す）。
    /// journal が読めないときは、退避が完全で、本体が退避の A と完全に一致するときだけ片づけ、そうでなければ Pending。
    /// </summary>
    private Recovery RecoverLocked(string id)
    {
        CleanTmp(id);
        if (!File.Exists(NextPath(id, ".journal")))
        {
            return Recovery.None;
        }

        (JournalKind Kind, JournalDto? Dto) parsed;
        try
        {
            parsed = ReadJournal(id);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return Recovery.Pending;
        }

        var live = Read(LivePaths(id));
        if (live.Json is null)
        {
            // 本体の json は、入れ替えの間もなくならない。ないのは、旧版の Delete など、別の手で消されたとき：復活させず、前の版と退避も片づける
            // （規則 N：有効な退避の A は、他に複製がなければ、消す前に .quarantine へ残す）
            KeepBeforeDrop(id, live);
            DeletePreviousFiles(id, includeLock: false);
            return Recovery.Recovered;
        }

        try
        {
            var next = ValidNext(id);
            if (parsed.Kind == JournalKind.Newer)
            {
                return Recovery.Pending;
            }

            if (parsed.Kind == JournalKind.Unreadable)
            {
                if (next is not null && Same(live, next.Value.Snap))
                {
                    return DropStaging(id, journalFirst: true) ? Recovery.Recovered : Recovery.Pending;
                }

                return Recovery.Pending;
            }

            var j = parsed.Dto!;
            var revA = RevisionOfHashes(j.A.J, j.A.P, j.A.S);
            var lj = Sha(live.Json);
            var lp = Sha(live.Png);
            var ls = Sha(live.Source);
            var lc = CoreHash(live.Json);
            if (CreatedOf(live) is { } created && created != j.Created)
            {
                // 別のアイコン（作り直されたもの）の本体は触らない。止まった保存の A だけ、消す前に残す（規則 N）
                KeepBeforeDrop(id, null);
                DropStaging(id);
                return Recovery.Recovered;
            }

            // 画像（png・source）の組と、json の「版」（exact＝A・B そのもの、core＝名前・タグだけ旧版が変えたもの）を調べる
            var imgA = lp == j.A.P && ls == j.A.S;
            var imgB = lp == j.B.P && ls == j.B.S;
            var imgMixed = (lp == j.A.P || lp == j.B.P) && (ls == j.A.S || ls == j.B.S);
            var jax = lj == j.A.J;
            var jbx = lj == j.B.J;
            var jac = lc.Length > 0 && lc == j.A.C;
            var jbc = lc.Length > 0 && lc == j.B.C;
            var act = Decide(imgA, imgB, imgMixed, jax, jbx, jac, jbc);
            if (imgB && !imgA && act is RecoveryAct.RollbackFull or RecoveryAct.RollbackImages)
            {
                // 前の版がすでにこの操作の世代の A になっている（昇格済み）なら、入れ替えは成功している。B の画像を A へ戻して B を捨てることはしない
                var pg = ReadGen(GenPath(id));
                var pv = Read(PreviousPaths(id));
                if (pg is not null && pg.Value.Revision == revA && pg.Value.Number == j.Gen && pv.Json is not null && pv.Png is not null && RevisionOf(pv) == revA)
                {
                    act = RecoveryAct.Pending;
                }
            }

            switch (act)
            {
                case RecoveryAct.Done:
                    return Promote(id, j, revA, next);
                case RecoveryAct.Drop:
                    DropStaging(id);
                    return Recovery.Recovered;
                case RecoveryAct.RollbackFull:
                case RecoveryAct.RollbackImages:
                    if (next is null || next.Value.Gen.Revision != revA)
                    {
                        return Recovery.Pending;
                    }

                    if (act == RecoveryAct.RollbackFull)
                    {
                        PutSet("rb", LivePaths(id), next.Value.Snap);
                    }
                    else
                    {
                        // json は、旧版が名前・タグだけを変えた A のもの：そのまま残し、画像だけ A に戻す
                        Put("rb.png", PngPath(id), next.Value.Snap.Png);
                        Put("rb.source", SourcePath(id), next.Value.Snap.Source);
                    }

                    DropStaging(id);
                    return Recovery.Recovered;
                default:
                    return Recovery.Pending;
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or FormatException or InvalidOperationException)
        {
            return Recovery.Pending;
        }
    }

    private enum RecoveryAct
    {
        /// <summary>入れ替えは済んでいる：昇格だけやり直す（本体は触らない）。</summary>
        Done,
        /// <summary>入れ替えは始まっていない：退避だけ消す（本体は触らない）。</summary>
        Drop,
        /// <summary>退避の A から本体の 3 ファイルを戻す。</summary>
        RollbackFull,
        /// <summary>画像だけ A へ戻す（json は旧版が名前・タグを変えた A のもの）。</summary>
        RollbackImages,
        /// <summary>決められない：何も書かない。</summary>
        Pending,
    }

    /// <summary>本体の画像の組と json の版から、回復の動きを決める（判定 3〜6。SPEC §26.1）。B の json を失わず、A の json を失わない。</summary>
    private static RecoveryAct Decide(bool imgA, bool imgB, bool imgMixed, bool jax, bool jbx, bool jac, bool jbc)
    {
        if (imgA && imgB)
        {
            // A と B で画像が同じ（json だけが違う）：json で見分ける
            return jbx ? RecoveryAct.Done : jax ? RecoveryAct.Drop : jbc ? RecoveryAct.Done : jac ? RecoveryAct.Drop : RecoveryAct.Pending;
        }

        if (imgB)
        {
            // B の画像：json が B のもの（旧版の名前変更つきも）なら入れ替えは済んでいる。A のもの（json は最後に書くので、書く前）なら、画像を A へ戻す
            return jbx ? RecoveryAct.Done : jax ? RecoveryAct.RollbackFull : jbc ? RecoveryAct.Done : jac ? RecoveryAct.RollbackImages : RecoveryAct.Pending;
        }

        if (imgA)
        {
            // A の画像：json が A のもの（旧版の名前変更つきも）なら始まっていない。B の json そのものなら、戻している途中（json が最後）なので、戻しきる
            return jax || jac ? RecoveryAct.Drop : jbx ? RecoveryAct.RollbackFull : RecoveryAct.Pending;
        }

        if (imgMixed)
        {
            return jax || jbx ? RecoveryAct.RollbackFull : jac ? RecoveryAct.RollbackImages : RecoveryAct.Pending;
        }

        return RecoveryAct.Pending;
    }

    /// <summary>入れ替えは済んでいる：前の版がすでに A（この操作の世代）なら片づけるだけ、そうでなければ、退避から昇格をやり直す。本体には触らない。</summary>
    private Recovery Promote(string id, JournalDto j, string revA, (Snapshot Snap, Gen Gen)? next)
    {
        var gen = ReadGen(GenPath(id));
        var prev = Read(PreviousPaths(id));
        var promoted = gen is not null && gen.Value.Revision == revA && gen.Value.Number == j.Gen && prev.Json is not null && prev.Png is not null && RevisionOf(prev) == revA;
        if (promoted)
        {
            DropStaging(id);
            return Recovery.Recovered;
        }

        if (next is null || next.Value.Gen.Revision != revA)
        {
            return Recovery.Pending;
        }

        PromoteFrom(id, next.Value.Snap, GenText(revA, j.Created, j.Gen), new HashSet<string> { revA, RevisionOfHashes(j.B.J, j.B.P, j.B.S) });
        return Recovery.Recovered;
    }

    private static bool Same(Snapshot a, Snapshot b) => RevisionOf(a) == RevisionOf(b);

    private static string? CreatedOf(Snapshot live)
    {
        try
        {
            var icon = JsonSerializer.Deserialize<LibraryIcon>(live.Json ?? [], Json);
            return icon is null ? null : CreatedText(icon.CreatedAt);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>書きかけで残った一時ファイル（tmp を書いたあと、入れ替えの前に落ちた）を消す。錠を取った中で呼ぶ。</summary>
    private void CleanTmp(string id)
    {
        var paths = new List<string>();
        foreach (var ext in new[] { ".json", ".png", ".source" })
        {
            paths.Add(Path.Combine(Root, id + ext + ".tmp"));
            paths.Add(PrevPath(id, ext + ".tmp"));
            paths.Add(NextPath(id, ext + ".tmp"));
        }

        paths.Add(GenPath(id) + ".tmp");
        paths.Add(NextPath(id, ".gen.tmp"));
        paths.Add(NextPath(id, ".journal.tmp"));
        foreach (var p in paths)
        {
            try
            {
                if (File.Exists(p))
                {
                    File.Delete(p);
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // 消せなければ、そのまま
            }
        }
    }

    /// <summary>回復待ちの出口。保存前の版に戻す（RestoreSaved）の 1 つだけ（SPEC §26.1 手順 8）。再試行（Retry）は、何も変えずに、もう一度試すだけ。</summary>
    public enum ResolveChoice
    {
        Retry,
        RestoreSaved,
    }

    /// <summary>
    /// 出口が使える退避：journal が読めて（現在の版）、退避が完全で（3 ファイルのハッシュが印と一致）、退避が journal の A と同じ版であるときだけ。
    /// 満たさなければ（journal が読めない・将来の版・退避が壊れている・ない・別の版）、出口は出さず、利用者に手で確かめてもらう。
    /// </summary>
    private (Snapshot Snap, Gen Gen, JournalDto Journal)? RestorableNext(string id)
    {
        try
        {
            // ReadJournal が dto を返すのは、journal が読めて現在の版のときだけ（読めない・将来の版は null）
            var (_, dto) = ReadJournal(id);
            var next = ValidNext(id);
            if (dto is null || next is null || next.Value.Gen.Revision != RevisionOfHashes(dto.A.J, dto.A.P, dto.A.S))
            {
                return null;
            }

            return (next.Value.Snap, next.Value.Gen, dto);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    /// <summary>
    /// 回復待ちの出口（Pending のときだけ実行する。錠を取ったあと、先に自動回復を試み、回復できたら何もしない）。錠が取れなければ Busy。
    ///   Retry＝何も変えない（もう一度試すだけ）。
    ///   RestoreSaved＝退避の A を本体へ書く。外す今の本体は、他に同じ revision の複製がなければ、先に .quarantine へ残す。前の版（.previous\&lt;id&gt;.*・.gen）は書かない。
    ///     使えるのは、有効な退避があり、journal が読めて、A が完全に確かめられるときだけ（そうでなければ NoExit）。
    /// </summary>
    public ReplaceResult Resolve(string id, ResolveChoice choice)
    {
        Checked(id);
        if (!File.Exists(MetaPath(id)))
        {
            return Fail(ReplaceReason.NotFound);
        }

        try
        {
            Directory.CreateDirectory(PreviousDir);
            using var guard = AcquireLock(id, attempts: 4);
            if (guard is null)
            {
                return Fail(ReplaceReason.Busy);
            }

            if (RecoverLocked(id) != Recovery.Pending)
            {
                // 先に自動で片づいた：選んだ操作は行わなかった（UI が知らせる）
                return new ReplaceResult(true, Revision(id), ReplaceReason.AlreadyResolved);
            }

            if (choice == ResolveChoice.Retry)
            {
                return new ReplaceResult(false, Revision(id), ReplaceReason.Pending, true);
            }

            var restorable = RestorableNext(id);
            if (restorable is null)
            {
                return Fail(ReplaceReason.NoExit, pending: true);
            }

            var (a, gen, journal) = restorable.Value;
            var current = Read(LivePaths(id));
            var currentRev = RevisionOf(current);
            var prevValid = ValidPrevious(id, journal.Created);
            if ((current.Json is not null || current.Png is not null) && currentRev != gen.Revision && (prevValid is null || RevisionOf(prevValid) != currentRev))
            {
                Quarantine(id, current);
            }

            PutSet("rb", LivePaths(id), a);
            DropStaging(id);
            return new ReplaceResult(true, Revision(id), null);
        }
        catch (QuarantineException)
        {
            return Fail(ReplaceReason.QuarantineFailed, pending: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return Fail(ReasonOf(ex), pending: true);
        }
    }

    /// <summary>回復の途中のアイコンの id（journal がある）。一覧が、前の版を「準備中」と見せるのに使う。</summary>
    public HashSet<string> PreparingIds()
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        if (!Directory.Exists(NextDir))
        {
            return set;
        }

        try
        {
            foreach (var f in Directory.EnumerateFiles(NextDir, "*.journal"))
            {
                var id = Path.GetFileNameWithoutExtension(f);
                if (IsValidId(id))
                {
                    set.Add(id);
                }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // 数えられなければ、準備中はなし
        }

        return set;
    }

    private static ReplaceResult Fail(string reason, bool pending = false) => new(false, null, reason, pending);

    private static string ReasonOf(Exception e) => e switch
    {
        PathTooLongException => ReplaceReason.PathTooLong,
        UnauthorizedAccessException => ReplaceReason.Denied,
        _ => ReplaceReason.Unreachable,
    };

    /// <summary>本体の入れ替えのロールバックも失敗した（退避と journal を残してある）。</summary>
    private sealed class RecoveryPendingException(Exception inner) : Exception(inner.Message, inner);

    /// <summary>錠を取り、IO の失敗を理由に直す。錠は同じアイコンへの同時の書き込みを 1 つずつにするためのもの（異なる窓・異なる人でも効く）。</summary>
    private ReplaceResult Guarded(string id, Func<ReplaceResult> body)
    {
        Checked(id);
        // ないアイコンのために、.previous や錠のファイルを作らない（消えたルートを作り直してしまうこともない）
        if (!File.Exists(MetaPath(id)))
        {
            return Fail(ReplaceReason.NotFound);
        }

        try
        {
            Directory.CreateDirectory(PreviousDir);
            using var guard = AcquireLock(id);
            if (guard is null)
            {
                // 別の書き込みが続いている。待ちきれなければ、先に変えられたものとして扱う
                return Fail(ReplaceReason.Conflict);
            }

            // 前に止まった操作があれば、先に回復する（回復できなければ、何も書かない）
            if (RecoverLocked(id) == Recovery.Pending)
            {
                return Fail(ReplaceReason.Pending, pending: true);
            }

            return body();
        }
        catch (RecoveryPendingException ex)
        {
            return Fail(ReasonOf(ex.InnerException!), pending: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            // InvalidOperationException は、PutGen の確認（最後の砦）が働いたとき。例外で外へ出さず、失敗の結果にする（退避と journal は残り、次の入口で回復する）
            return Fail(ReasonOf(ex));
        }
    }

    private FileStream? AcquireLock(string id, int attempts = 40)
    {
        for (var i = 0; i < attempts; i++)
        {
            try
            {
                return new FileStream(LockPath(id), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            }
            catch (IOException) when (File.Exists(LockPath(id)))
            {
                Thread.Sleep(50);
            }
        }

        return null;
    }

    private (string Json, string Png, string Source) LivePaths(string id) => (MetaPath(id), PngPath(id), SourcePath(id));

    private (string Json, string Png, string Source) PreviousPaths(string id) => (PrevPath(id, ".json"), PrevPath(id, ".png"), PrevPath(id, ".source"));

    private (string Json, string Png, string Source) NextPaths(string id) => (NextPath(id, ".json"), NextPath(id, ".png"), NextPath(id, ".source"));

    private string NextDir => Path.Combine(PreviousDir, ".next");

    private string NextPath(string id, string ext) => Path.Combine(NextDir, id + ext);

    private static Snapshot Read((string Json, string Png, string Source) p) => new(ReadOrNull(p.Json), ReadOrNull(p.Png), ReadOrNull(p.Source));

    private static byte[]? ReadOrNull(string path) => File.Exists(path) ? File.ReadAllBytes(path) : null;

    /// <summary>3 つのファイルを書く（png → source → json の順。段階の名前は prefix.png・prefix.source・prefix.json）。</summary>
    private void PutSet(string prefix, (string Json, string Png, string Source) p, Snapshot s, bool durable = false)
    {
        Put(prefix + ".png", p.Png, s.Png, durable);
        Put(prefix + ".source", p.Source, s.Source, durable);
        Put(prefix + ".json", p.Json, s.Json, durable);
    }

    private void Put(string step, string path, byte[]? bytes, bool durable = false)
    {
        Step(step);
        WriteOne(path, bytes, durable);
    }

    /// <summary>1 つのファイルを、一時ファイルに書いてから入れ替える（null なら消す）。失敗したら、書きかけの一時ファイルを消す。</summary>
    private static void WriteOne(string path, byte[]? bytes, bool durable = false)
    {
        if (bytes is null)
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }

            return;
        }

        var temp = path + ".tmp";
        try
        {
            if (durable)
            {
                // 退避と journal は、電源が落ちても残るよう、ディスクへ書き出してから入れ替える（Flush(true)）
                using var fs = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None);
                fs.Write(bytes);
                fs.Flush(true);
            }
            else
            {
                File.WriteAllBytes(temp, bytes);
            }

            File.Move(temp, path, overwrite: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // 書きかけの一時ファイルを残さない（ディレクトリが置かれているなど、消せなければそのまま）
            try
            {
                if (File.Exists(temp))
                {
                    File.Delete(temp);
                }
            }
            catch (Exception inner) when (inner is IOException or UnauthorizedAccessException)
            {
                // 元の例外のほうを投げる
            }

            throw;
        }
    }

    // ---- 保存先の状態 ----

    /// <summary>
    /// 保存先に書けるか・共有フォルダか。UI が上書きの既定（自分のフォルダなら上書き、共有フォルダなら別のアイコン）を決めるのに使う。
    /// 書けるかは、実際に一時ファイルを作って消せるかで見る（権限の表示だけでは、共有フォルダの実際の状態と合わないことがある）。
    /// </summary>
    public LibraryProbe Probe()
    {
        // ないルートは作らない（作るのは Add だけ。消えた共有フォルダの場所を、確かめるだけで作り直さない）。ないなら書けない扱い
        var exists = Directory.Exists(Root);
        var writable = false;
        try
        {
            if (!exists)
            {
                return new LibraryProbe(Root, false, false, IsNetworkPath(Root));
            }

            var probe = Path.Combine(Root, $".probe-{Guid.NewGuid():N}.tmp");
            File.WriteAllBytes(probe, [0]);
            File.Delete(probe);
            writable = true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            // 書けない（読み取り専用・つながらない）
        }

        return new LibraryProbe(Root, exists, writable, IsNetworkPath(Root));
    }

    /// <summary>共有フォルダ（UNC か、ネットワークドライブ）か。UNC の判定は、どの OS でも同じ（テストできるように分けてある）。</summary>
    public static bool IsNetworkPath(string path)
    {
        if (string.IsNullOrWhiteSpace(path))
        {
            return false;
        }

        if (IsUncPath(path))
        {
            return true;
        }

        try
        {
            var root = Path.GetPathRoot(path);
            return !string.IsNullOrEmpty(root) && root.Length >= 2 && root[1] == ':' && new DriveInfo(root).DriveType == DriveType.Network;
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    /// <summary>\\server\share 形式（\\?\UNC\ を含む）か。\\?\C:\ のようなローカルのパスは UNC ではない。</summary>
    public static bool IsUncPath(string path)
    {
        var p = path.Replace('/', '\\');
        if (!p.StartsWith("\\\\", StringComparison.Ordinal))
        {
            return false;
        }

        if (p.StartsWith("\\\\?\\", StringComparison.Ordinal) || p.StartsWith("\\\\.\\", StringComparison.Ordinal))
        {
            return p.StartsWith("\\\\?\\UNC\\", StringComparison.OrdinalIgnoreCase);
        }

        return true;
    }

    private void WriteMeta(LibraryIcon icon)
    {
        var temp = MetaPath(icon.Id) + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(icon, Json));
        File.Move(temp, MetaPath(icon.Id), overwrite: true);
    }

    private static List<string> NormalizeTags(IEnumerable<string> tags) =>
        tags.Select(t => t.Trim()).Where(t => t.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToList();

    /// <summary>Slug の長さの上限。連番（-2 など）を付けても <see cref="MaxIdLength"/> に収まるようにしてある。</summary>
    public const int MaxSlugLength = 60;

    /// <summary>id として受け付ける長さの上限。</summary>
    public const int MaxIdLength = 80;

    private static readonly string[] ReservedNames =
        ["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"];

    /// <summary>ファイル名に使える id にする。日本語などは残し、パスに使えない文字だけを置き換える。</summary>
    public static string Slug(string name)
    {
        var s = TrimId(UnsafeChars().Replace((name ?? string.Empty).Trim(), "_"));
        if (s.Length > MaxSlugLength)
        {
            // 切った末尾に空白や「.」が来ることがあるので、切ってからもう一度落とす
            s = TrimId(s[..MaxSlugLength]);
        }

        if (s.Length == 0)
        {
            return "icon";
        }

        // CON や NUL は Windows では拡張子を付けてもファイル名に使えない
        return ReservedNames.Contains(s, StringComparer.OrdinalIgnoreCase) ? s + "_" : s;
    }

    private static string TrimId(string s) => s.Trim('.', ' ', '_');

    /// <summary>
    /// ファイル名の一部として安全に使える id か。Slug(id) == id で判定すると、切り詰めや連番で作った id が
    /// 弾かれて読めなくなるので、「パスとして危なくないか」だけを見る。
    /// </summary>
    internal static bool IsValidId(string? id) =>
        !string.IsNullOrEmpty(id)
        && id.Length <= MaxIdLength
        && id.IndexOfAny(Path.GetInvalidFileNameChars()) < 0
        && !UnsafeChars().IsMatch(id)
        && id is not "." and not ".."
        && !id.Contains("..", StringComparison.Ordinal)
        && !id.StartsWith(' ') && !id.EndsWith(' ')
        && !id.StartsWith('.') && !id.EndsWith('.');

    private static string Checked(string id) => IsValidId(id) ? id : throw UserErrors.Argument(L($"不正な id です：{id}", $"Invalid id: {id}"));

    private string MetaPath(string id) => Path.Combine(Root, id + ".json");

    private string PngPath(string id) => Path.Combine(Root, id + ".png");

    private string SourcePath(string id) => Path.Combine(Root, id + ".source");

    /// <summary>上書き前の版を 1 つ残す場所。一覧は直下の *.json だけを見るので、ここは旧版の一覧には出ない。</summary>
    private string PreviousDir => Path.Combine(Root, ".previous");

    private string PrevPath(string id, string ext) => Path.Combine(PreviousDir, id + ext);

    private string LockPath(string id) => Path.Combine(PreviousDir, id + ".lock");

    [GeneratedRegex(@"[\\/:*?""<>|\x00-\x1f]+")]
    private static partial Regex UnsafeChars();
}
