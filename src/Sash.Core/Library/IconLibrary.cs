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
public sealed record ReplaceResult(bool Ok, string? Revision, string? Reason);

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
}

/// <summary>開いたときのアイコンの中身（1 回の読み取りから作ったもの）と、その revision・前の版の有無。</summary>
public sealed record LibraryDetail(LibraryIcon Icon, byte[] Png, byte[]? Source, string Revision, bool HasPrevious);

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

    public IReadOnlyList<LibraryIcon> List() => Enumerate().OrderByDescending(i => i.CreatedAt).ToList();

    /// <summary>登録されているアイコンの数（List と同じ数え方。PNG の中身は読まない）。UI が「空か」だけを知りたいときに使う。</summary>
    public int Count() => Enumerate().Count();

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

    public LibraryIcon? Get(string id) => IsValidId(id) && File.Exists(MetaPath(id))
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
        var icon = Get(id) ?? throw new FileNotFoundException(L($"アイコン {id} が見つかりません。", $"Icon {id} was not found."));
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

    private void DeletePreviousFiles(string id, bool includeLock = true)
    {
        var paths = new List<string> { PrevPath(id, ".json"), PrevPath(id, ".png"), PrevPath(id, ".source"), GenPath(id) };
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

    /// <summary>1 つのアイコンの 3 つのファイルの中身（ないものは null）。</summary>
    private sealed record Snapshot(byte[]? Json, byte[]? Png, byte[]? Source);

    /// <summary>
    /// json・png・source の 3 つのファイルの中身から作る SHA-256（16 進）。ないファイルは空として数える。
    /// json に項目を足さずに「開いたあとに変わったか」を見分けるためのもの。旧版が名前やタグを書き換えても変わる。
    /// </summary>
    public string Revision(string id) => RevisionOf(Read(LivePaths(Checked(id))));

    private static string RevisionOf(Snapshot s) =>
        Convert.ToHexString(SHA256.HashData(System.Text.Encoding.ASCII.GetBytes($"{Sha(s.Json)}|{Sha(s.Png)}|{Sha(s.Source)}"))).ToLowerInvariant();

    private static string Sha(byte[]? b) => Convert.ToHexString(SHA256.HashData(b ?? [])).ToLowerInvariant();

    /// <summary>
    /// 上書き前の版が、今のアイコンの前の版として使えるか：3 ファイルがそろい、同じ世代の印（<c>.gen</c>）と一致し、本体と同じアイコンのもの
    /// （作った日が同じ）であること。書き込みの途中で失敗した版・消したアイコンの前の版・作り直したアイコンの前の版は「なし」になる。
    /// </summary>
    public bool HasPrevious(string id)
    {
        Checked(id);
        LibraryIcon? live;
        try
        {
            live = Get(id);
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

    /// <summary>世代の印：1 行目＝前の版の 3 ファイルの revision、2 行目＝そのアイコンの作った日。</summary>
    private static string GenText(Snapshot s, DateTimeOffset createdAt) => $"{RevisionOf(s)}\n{CreatedText(createdAt)}";

    private static (string Revision, string CreatedAt)? ParseGen(string? text)
    {
        var lines = (text ?? string.Empty).Split('\n');
        return lines.Length == 2 && lines[0].Length == 64 && lines[1].Length > 0 ? (lines[0], lines[1].TrimEnd('\r')) : null;
    }

    /// <summary>使える前の版（なければ null）。3 ファイルのハッシュが世代の印と一致し、作った日が本体のものと同じときだけ。</summary>
    private Snapshot? ValidPrevious(string id, DateTimeOffset liveCreatedAt)
    {
        string? text;
        try
        {
            text = File.Exists(GenPath(id)) ? File.ReadAllText(GenPath(id)) : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }

        var gen = ParseGen(text);
        if (gen is null || gen.Value.CreatedAt != CreatedText(liveCreatedAt))
        {
            return null;
        }

        var prev = Read(PreviousPaths(id));
        return prev.Json is not null && prev.Png is not null && RevisionOf(prev) == gen.Value.Revision ? prev : null;
    }

    /// <summary>開いたときの中身と revision を、同じ 1 回の読み取りから作る（中身と revision が別の時点のものにならない）。ないときは null。</summary>
    public LibraryDetail? ReadDetail(string id)
    {
        Checked(id);
        var snap = Read(LivePaths(id));
        if (snap.Json is null)
        {
            return null;
        }

        var icon = JsonSerializer.Deserialize<LibraryIcon>(snap.Json, Json);
        if (icon is null || !IsValidId(icon.Id))
        {
            return null;
        }

        var png = snap.Png ?? throw new FileNotFoundException(L($"アイコン {id} の画像が見つかりません。", $"The image of icon {id} was not found."));
        return new LibraryDetail(icon, png, snap.Source, RevisionOf(snap), ValidPrevious(id, icon.CreatedAt) is not null);
    }

    /// <summary>
    /// 上書きする。expectedRevision（開いたときの <see cref="Revision"/>）が今と違えば、何も書かずに conflict を返す。
    /// 手順：錠 → revision の確認 → 今の版を .previous に 1 つ残す → png・source を一時ファイル経由で入れ替え → json を最後に入れ替え。
    /// 途中で失敗したら元の版へ戻し、理由を返す。Id と CreatedAt は変えない（一覧の並びは作った日のまま）。
    /// 名前とタグは、渡されたときだけ変える。
    /// </summary>
    public ReplaceResult Replace(string id, string expectedRevision, byte[] png, byte[]? source, string? sourceName, string? sourceContentType, JsonObject? options, string? name, IReadOnlyList<string>? tags)
    {
        return Guarded(id, () =>
        {
            if (!File.Exists(MetaPath(id)))
            {
                return Fail(ReplaceReason.NotFound);
            }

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

            // 前の版を残す。書く前の前の版を取っておき、前の版の書き込みか本体の書き込みが失敗したら、本体も前の版も元に戻す
            // （「Ok でなければ何も書き換えていない」）。前の版は、世代の印を最後に書くので、途中で失敗した組は「前の版なし」になる
            var oldPrevious = ReadPrevious(id);
            try
            {
                WritePrevious(id, new PreviousState(current, GenText(current, icon.CreatedAt)));
                Write(LivePaths(id), after);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                TryRollback(id, current);
                TryRestorePrevious(id, oldPrevious);
                throw;
            }

            return new ReplaceResult(true, RevisionOf(after), null);
        });
    }

    /// <summary>
    /// 前の版に戻す。今の版と前の版を入れ替えるので、もう一度呼ぶと、戻す前の版に戻る。
    /// expectedRevision は <see cref="Replace"/> と同じ。
    /// </summary>
    public ReplaceResult RestorePrevious(string id, string expectedRevision)
    {
        return Guarded(id, () =>
        {
            if (!File.Exists(MetaPath(id)))
            {
                return Fail(ReplaceReason.NotFound);
            }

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

            var oldPrevious = ReadPrevious(id);
            try
            {
                Write(LivePaths(id), previous);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                TryRollback(id, current);
                TryRestorePrevious(id, oldPrevious);
                throw;
            }

            // 戻す前の版を前の版として残す（もう一度戻せる）。失敗しても、戻すこと自体は済んでいる（前の版は、元のままに戻す）
            try
            {
                WritePrevious(id, new PreviousState(current, GenText(current, liveIcon.CreatedAt)));
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                TryRestorePrevious(id, oldPrevious);
            }

            return new ReplaceResult(true, RevisionOf(previous), null);
        });
    }

    private static ReplaceResult Fail(string reason) => new(false, null, reason);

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

            return body();
        }
        catch (PathTooLongException)
        {
            return Fail(ReplaceReason.PathTooLong);
        }
        catch (UnauthorizedAccessException)
        {
            return Fail(ReplaceReason.Denied);
        }
        catch (IOException)
        {
            return Fail(ReplaceReason.Unreachable);
        }
    }

    private FileStream? AcquireLock(string id)
    {
        for (var i = 0; i < 40; i++)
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

    private static Snapshot Read((string Json, string Png, string Source) p) => new(ReadOrNull(p.Json), ReadOrNull(p.Png), ReadOrNull(p.Source));

    private static byte[]? ReadOrNull(string path) => File.Exists(path) ? File.ReadAllBytes(path) : null;

    /// <summary>3 つのファイルを書く。一時ファイルに書いてから入れ替え、画像を先に、json を最後にする（途中で失敗しても、一覧には新旧どちらかの完全な json だけが出る）。</summary>
    private static void Write((string Json, string Png, string Source) p, Snapshot s)
    {
        WriteOne(p.Png, s.Png);
        WriteOne(p.Source, s.Source);
        WriteOne(p.Json, s.Json);
    }

    private static void WriteOne(string path, byte[]? bytes)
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
            File.WriteAllBytes(temp, bytes);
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

    /// <summary>前の版の 3 ファイルと世代の印。</summary>
    private sealed record PreviousState(Snapshot Files, string? Gen);

    private PreviousState ReadPrevious(string id) => new(Read(PreviousPaths(id)), ReadOrNull(GenPath(id)) is { } g ? System.Text.Encoding.UTF8.GetString(g) : null);

    /// <summary>
    /// 前の版を書く。まず世代の印を消し（途中で失敗した組は「前の版なし」になる）、3 ファイルを書いてから、印を最後に書く。
    /// </summary>
    private void WritePrevious(string id, PreviousState s)
    {
        WriteOne(GenPath(id), null);
        Write(PreviousPaths(id), s.Files);
        WriteOne(GenPath(id), s.Gen is null ? null : System.Text.Encoding.UTF8.GetBytes(s.Gen));
    }

    /// <summary>失敗した書き込みの前の、前の版へ戻す（戻せなければ、印がないので「前の版なし」になる）。</summary>
    private void TryRestorePrevious(string id, PreviousState old)
    {
        try
        {
            WritePrevious(id, old);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // 戻せなかったら、前の版はなし（食い違った組を使わない）
        }
    }

    /// <summary>失敗した書き込みを、直前の版へ戻す（戻せなくても、元の例外のほうを優先して投げるので握りつぶす）。</summary>
    private void TryRollback(string id, Snapshot original)
    {
        try
        {
            Write(LivePaths(id), original);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // 戻せなかったら、.previous に前の版が残っているので、そこから戻せる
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
