using System.Runtime.Versioning;
using System.Text.Json;
using Sash.Core;
using Sash.Core.CustomUI;
using Sash.Core.Excel;
using Sash.Core.Packaging;
using Sash.Core.Recovery;
using Sash.Core.Settings;
using Sash.Core.Update;
using Sash.Excel;
using static Sash.Core.Localization.Text;

namespace Sash.App;

/// <summary>UI からの要求を種類ごとに処理する。要求と応答の型は ui/src/bridge.ts と対応させる。</summary>
[SupportedOSPlatform("windows")]
internal sealed class MessageRouter(IWin32Window owner, SettingsStore settings, RecipeStore recipes, Lazy<ExcelService> excel, ImageMsoCache iconCache, Action closeWindow, Action<object> postEvent)
{
    private static readonly bool ExcelInstalled = ExcelService.IsInstalled;

    /// <summary>入っている Excel の版。取り込み済みのアイコンを作った版と違えば、取り込み直しを勧める。</summary>
    private static readonly Lazy<string?> InstalledExcelVersion = new(() => ExcelInstalled ? ExcelEnvironment.InstalledVersion() : null);

    private readonly ImageMsoPrefetch _prefetch = CreatePrefetch(iconCache, postEvent);
    private readonly UpdateService _update = new(settings);
    private UpdateRelease? _lastRelease;

    public async Task<HostResponse> HandleAsync(HostRequest request)
    {
        try
        {
            var body = request.Payload is { ValueKind: not JsonValueKind.Null } p ? p : (JsonElement?)null;
            object? payload = request.Type switch
            {
                "app.info" => GetAppInfo(),
                "app.close" => Close(),
                "app.titleBarTheme" => SetTitleBarTheme(Read<TitleBarRequest>(body)),
                "app.log" => WriteUiLog(Read<UiLogRequest>(body)),
                "file.open" => await OpenFileAsync(body),
                // 読み書きは UI スレッドから外す。共有フォルダや大きいブックで、ウィンドウの枠が「応答なし」にならないように
                "file.save" => await RunOffUiAsync(Read<SaveRequest>(body), SaveFile),
                "file.fingerprint" => await RunOffUiAsync(Read<PathRequest>(body), FileFingerprint),
                "file.read" => await ReadFileAsync(body),
                "file.exportText" => await ExportTextAsync(Read<ExportRequest>(body)),
                "file.recent" => RecentFiles(),
                "file.removeRecent" => RemoveRecent(Read<PathRequest>(body)),
                "settings.get" => ToDto(settings.Load()),
                "settings.set" => SetSettings(Read<SettingsDto>(body)),
                "excel.openWorkbooks" => ExcelInstalled ? await excel.Value.ListOpenWorkbooksAsync() : [],
                "excel.apply" => await ApplyAsync(Read<ApplyRequest>(body)),
                "excel.imageMso" => await ImageMsoAsync(Read<ImageMsoRequest>(body)),
                "update.check" => await CheckUpdateAsync(),
                "update.install" => await InstallUpdateAsync(),
                "update.status" => UpdateStatus(),
                "update.openPage" => OpenPage(Read<UrlRequest>(body)),
                "library.list" => await Task.Run(LibraryList),
                // 件数だけ（PNG を読まない軽い呼び出し。UI が「ライブラリが空か」を知るのに使う）
                "library.count" => await Task.Run(() => (object)new { count = Library().Count() }),
                "library.get" => await RunOffUiAsync(Read<IdRequest>(body), LibraryGet),
                "library.save" => await RunOffUiAsync(Read<LibrarySaveRequest>(body), LibrarySave),
                "library.replace" => await RunOffUiAsync(Read<LibraryReplaceRequest>(body), LibraryReplace),
                "library.restorePrevious" => await RunOffUiAsync(Read<LibraryRestoreRequest>(body), LibraryRestorePrevious),
                "library.probe" => await Task.Run(LibraryProbe),
                "library.resolve" => await RunOffUiAsync(Read<LibraryResolveRequest>(body), LibraryResolve),
                "library.update" => await RunOffUiAsync(Read<LibraryUpdateRequest>(body), LibraryUpdate),
                "library.delete" => await RunOffUiAsync(Read<IdRequest>(body), LibraryDelete),
                "library.chooseFolder" => ChooseLibraryFolder(),
                "library.toggleFavorite" => ToggleFavorite(Read<IdRequest>(body)),
                "icons.fromExecutable" => IconsFromExecutable(),
                "icons.prefetchStatus" => PrefetchStatus(_prefetch.GetStatus()),
                "icons.prefetchStart" => PrefetchStart(Read<PrefetchStartRequest>(body)),
                "icons.prefetchCancel" => PrefetchCancel(),
                "recipes.list" => recipes.List(),
                "recipes.save" => SaveRecipe(body),
                "recipes.delete" => DeleteRecipe(Read<IdRequest>(body)),
                "vba.read" => await ReadVbaAsync(Read<PathRequest>(body)),
                "vba.insert" => await InsertVbaAsync(Read<VbaInsertRequest>(body)),
                "vba.replaceLine" => await ReplaceLineAsync(Read<VbaReplaceRequest>(body)),
                "vba.reveal" => await RevealVbaAsync(Read<VbaRevealRequest>(body)),
                "excel.setWindowWidth" => await SetWindowWidthAsync(Read<WindowWidthRequest>(body)),
                "excel.runMacro" => await RunMacroAsync(Read<RunMacroRequest>(body)),
                "excel.labels" => ExcelInstalled ? await excel.Value.GetLabelsAsync(Read<LabelsRequest>(body).Ids) : new Dictionary<string, string>(),
                "recovery.write" => await RunOffUiAsync(Read<RecoveryWriteRequest>(body), RecoveryWrite),
                "recovery.read" => await RunOffUiAsync(Read<PathRequest>(body), RecoveryRead),
                "recovery.delete" => RecoveryDelete(Read<PathRequest>(body)),
                "recovery.list" => await Task.Run(RecoveryList),
                "backup.list" => BackupList(Read<PathRequest>(body)),
                "backup.restore" => await RunOffUiAsync(Read<BackupRestoreRequest>(body), BackupRestore),
                _ => throw new InvalidOperationException(L($"不明な要求です：{request.Type}", $"Unknown request: {request.Type}")),
            };
            return new HostResponse(request.Id, true, payload, null);
        }
        catch (Exception ex)
        {
            return new HostResponse(request.Id, false, null, DescribeError(ex));
        }
    }

    /// <summary>ダイアログを出さない読み書きを、UI スレッドの外で動かす（要求の読み取りは UI スレッドで済ませてから渡す）。</summary>
    private static Task<object?> RunOffUiAsync<TReq>(TReq req, Func<TReq, object?> work) => Task.Run(() => work(req));

    /// <summary>UI の想定外の例外（window の error / unhandledrejection）をログに残す。製品版は開発者ツールが使えないため。</summary>
    private static object? WriteUiLog(UiLogRequest req)
    {
        var text = $"[UI {req.Level ?? "error"}] {req.Message}";
        AppLog.Write(string.IsNullOrWhiteSpace(req.Stack) ? text : $"{text}{Environment.NewLine}{req.Stack}");
        return null;
    }

    /// <summary>
    /// 失敗を利用者向けの文言にする。利用者向けに書いた文言（UserFacingException）があればそれを優先し、
    /// Excel が忙しいときやファイルが別のプログラムに開かれているときは、何をすればよいかがわかる文言にする。
    /// </summary>
    private static string DescribeError(Exception ex)
    {
        for (var e = ex; e is not null; e = e.InnerException)
        {
            if (e is UserFacingException)
            {
                // 利用者には分かる言葉だけを見せ、元の例外はログに残す
                if (e.InnerException is not null)
                {
                    AppLog.Write("失敗の詳細", e.InnerException);
                }

                return e.Message;
            }
        }

        if (ExcelService.IsBusy(ex))
        {
            return ExcelService.BusyMessage;
        }

        for (var e = ex; e is not null; e = e.InnerException)
        {
            if (e is IOException io && IsSharingViolation(io))
            {
                return L("ファイルが別のプログラム（Excel など）で開かれているため、書き込めません。Excel で開いている場合は「反映（F5）」を使うか、Excel でブックを閉じてからやり直してください。",
                    "The file is open in another program (such as Excel) and cannot be written. If it is open in Excel, use Apply (F5), or close the workbook in Excel and try again.");
            }
        }

        if (ex is UnauthorizedAccessException)
        {
            return L($"ファイルにアクセスする権限がありません：{ex.Message}", $"Access to the file was denied: {ex.Message}");
        }

        // 利用者向けに書いた文言を持つ例外（と、OS が利用者の言語で返す入出力の文言）だけをそのまま見せる。
        // それ以外（.NET の英語や内部の言い回しの文）は見せず、ログに残して案内する
        // Sash.Core が利用者向けの文言を付けた ArgumentException・FormatException（UserErrors）も同じ扱い
        if (UserErrors.IsUserFacing(ex) || ex is InvalidOperationException or FileNotFoundException or DirectoryNotFoundException or PathTooLongException or IOException or OperationCanceledException)
        {
            return ex.Message;
        }

        AppLog.Write("想定外の失敗", ex);
        return L($"予期しないエラーが起きました（詳しくはログ：{AppLog.FilePath}）", $"An unexpected error occurred (see the log for details: {AppLog.FilePath})");
    }

    /// <summary>共有違反（ERROR_SHARING_VIOLATION = 32）かロック違反（ERROR_LOCK_VIOLATION = 33）か。</summary>
    private static bool IsSharingViolation(IOException ex) =>
        ex.HResult is unchecked((int)0x80070020) or unchecked((int)0x80070021);

    private static T Read<T>(JsonElement? body) =>
        body is { } b ? b.Deserialize<T>(HostJson.Options) ?? throw new InvalidOperationException(L("要求の内容が空です。", "The request is empty.")) : throw new InvalidOperationException(L("要求の内容が空です。", "The request is empty."));

    private static object GetAppInfo() => new
    {
        version = typeof(MessageRouter).Assembly.GetName().Version?.ToString(3),
        excelInstalled = ExcelInstalled,
        webView2Version = WebView2Version,
    };

    /// <summary>実行中の WebView2 ランタイムの版（MainForm が環境を作ったあとに入れる。バージョン情報で見せる）。</summary>
    internal static string? WebView2Version { get; set; }

    private object? Close()
    {
        closeWindow();
        return null;
    }

    // ---- ファイル ----

    /// <summary>パスが渡されなければファイルダイアログを出す。キャンセル時は null を返す。</summary>
    private async Task<object?> OpenFileAsync(JsonElement? body)
    {
        var path = body?.TryGetProperty("path", out var p) == true ? p.GetString() : null;
        if (string.IsNullOrEmpty(path))
        {
            using var dialog = new OpenFileDialog
            {
                Filter = L("Excel マクロブック / アドイン / テンプレート (*.xlsm;*.xlam;*.xltm;*.xlsb)|*.xlsm;*.xlam;*.xltm;*.xlsb", "Excel macro workbooks / add-ins / templates (*.xlsm;*.xlam;*.xltm;*.xlsb)|*.xlsm;*.xlam;*.xltm;*.xlsb"),
                Title = L("リボンを編集するブックを開く", "Open a workbook to edit its ribbon"),
            };
            if (dialog.ShowDialog(owner) != DialogResult.OK)
            {
                return null;
            }

            path = dialog.FileName;
        }

        // 読み込み（zip の展開）は UI スレッドの外で行う
        var target = path;
        return await Task.Run(() => Open(target));
    }

    public object Open(string path)
    {
        if (!RibbonPackage.IsSupported(path))
        {
            throw new InvalidOperationException(L(".xlsm / .xlam / .xltm / .xlsb のみ開けます。", "Only .xlsm / .xlam / .xltm / .xlsb files can be opened."));
        }

        if (!File.Exists(path))
        {
            throw new FileNotFoundException(L($"ファイルが見つかりません：{path}", $"File not found: {path}"));
        }

        var doc = RibbonPackage.Load(path);
        try
        {
            settings.AddRecent(doc.Path);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or UserFacingException)
        {
            // 最近使ったファイルに載せられないだけなので、開くことは続ける
        }

        return new
        {
            path = doc.Path,
            parts = ToPartDtos(doc),
            // 開いた時点のリボンの内容の照合値（ほかで書き換えられたかの検知に使う。§23.4）と、インターネットから取得した印（配布前チェックの案内。§23.5）
            fingerprint = RibbonFingerprint.Compute(doc),
            webMark = MarkOfTheWeb.IsMarked(doc.Path),
        };
    }

    private static IEnumerable<object> ToPartDtos(RibbonDocument doc) =>
        doc.Parts.Select(part => (object)new
        {
            version = part.Version,
            xml = part.Xml,
            images = part.Images.Select(i => new { id = i.RelationshipId, contentType = i.ContentType, base64 = Convert.ToBase64String(i.Data) }),
        });

    private static List<CustomUIPartChange> ToChanges(IReadOnlyList<PartDto> parts) =>
        parts.Select(p => new CustomUIPartChange(
            p.Version,
            p.Xml,
            p.AddImages.Select(i => new NewImage(i.Id, Convert.FromBase64String(i.Base64))).ToList(),
            p.RemoveImages)).ToList();

    private BackupService Backups() =>
        new(AppPaths.Backups, Math.Max(1, settings.Load().BackupGenerations));

    /// <summary>
    /// 保存・反映の前に、書き込める状態かを確かめる。ないファイルや読み取り専用のファイルは、
    /// バックアップを取ったり Excel のブックを閉じたりする前に、わかる言葉で断る。
    /// </summary>
    private static string CheckWritable(string path)
    {
        var full = Path.GetFullPath(path);
        var info = new FileInfo(full);
        if (!info.Exists)
        {
            throw new UserFacingException(L($"ファイルが見つかりません：{full}", $"File not found: {full}"));
        }

        if (info.IsReadOnly)
        {
            throw new UserFacingException(L($"読み取り専用のファイルのため保存できません。ファイルのプロパティで「読み取り専用」を外してください：{full}", $"The file is read-only and cannot be saved. Clear the Read-only attribute in the file properties: {full}"));
        }

        return full;
    }

    private object SaveFile(SaveRequest req)
    {
        var path = CheckWritable(req.Path);
        var changes = ToChanges(req.Parts);
        if (ExcelInstalled)
        {
            ThrowIfOpenElsewhere(path, L("Excel でこのブックが開かれているため保存できません。「反映（F5）」を使うと、Excel で閉じて書き込み、開き直します。", "This workbook is open in Excel and cannot be saved. Use Apply (F5) to close it in Excel, write the changes, and reopen it."));
        }

        var backup = Backups().Backup(path);
        RibbonPackage.Save(path, changes);
        // 書いた内容の照合値。次に「ほかで書き換えられたか」を調べるときの基準にする（読み直せなければ基準なし）
        return new { backup, fingerprint = TryFingerprint(path) };
    }

    private static IReadOnlyDictionary<string, string>? TryFingerprint(string path) => RibbonFingerprint.TryComputeFile(path);

    private object FileFingerprint(PathRequest req) => new { fingerprint = TryFingerprint(System.IO.Path.GetFullPath(req.Path)) };

    private static readonly string[] ReadExtensions = [".xlsm", ".xlam", ".xltm", ".xlsb", ".xml", ".json"];

    /// <summary>
    /// ファイルを開かずに、リボンの中身だけを読む（別のブックから取り込む・別のブックと比べる・ほかで変更された内容を見る。§23.3・§23.4）。
    /// 最近使ったファイルには載せない。ブック（.xlsm など）は customUI と画像、.xml は customUI の XML 1 つ、.json は Sash のリボン定義の文字列を返す。
    /// パスがなければファイルダイアログを出す（キャンセルなら null）。
    /// </summary>
    private async Task<object?> ReadFileAsync(JsonElement? body)
    {
        var path = body?.TryGetProperty("path", out var p) == true ? p.GetString() : null;
        if (string.IsNullOrEmpty(path))
        {
            using var dialog = new OpenFileDialog
            {
                Filter = L(
                    "ブック・customUI の XML・Sash のリボン定義 (*.xlsm;*.xlam;*.xltm;*.xlsb;*.xml;*.json)|*.xlsm;*.xlam;*.xltm;*.xlsb;*.xml;*.json|すべてのファイル (*.*)|*.*",
                    "Workbooks, customUI XML, Sash ribbon definitions (*.xlsm;*.xlam;*.xltm;*.xlsb;*.xml;*.json)|*.xlsm;*.xlam;*.xltm;*.xlsb;*.xml;*.json|All files (*.*)|*.*"),
                Title = L("リボンを読むファイルを選ぶ", "Choose a file to read the ribbon from"),
            };
            if (dialog.ShowDialog(owner) != DialogResult.OK)
            {
                return null;
            }

            path = dialog.FileName;
        }

        var target = path;
        return await Task.Run(() => ReadFile(target));
    }

    private static object ReadFile(string path)
    {
        var full = System.IO.Path.GetFullPath(path);
        if (!File.Exists(full))
        {
            throw new FileNotFoundException(L($"ファイルが見つかりません：{full}", $"File not found: {full}"));
        }

        var ext = System.IO.Path.GetExtension(full).ToLowerInvariant();
        if (!ReadExtensions.Contains(ext))
        {
            throw new InvalidOperationException(L(".xlsm / .xlam / .xltm / .xlsb / .xml / .json のファイルを選んでください。", "Choose a .xlsm / .xlam / .xltm / .xlsb / .xml / .json file."));
        }

        if (ext is ".xml" or ".json")
        {
            const long MaxTextBytes = 20 * 1024 * 1024;
            if (new FileInfo(full).Length > MaxTextBytes)
            {
                throw new UserFacingException(L("ファイルが大きすぎて読めません（20 MB まで）。", "The file is too large to read (up to 20 MB)."));
            }

            var text = File.ReadAllText(full);
            if (ext == ".json")
            {
                return new { path = full, kind = "sashJson", parts = Array.Empty<object>(), json = text };
            }

            var version = CustomUIXml.DetectVersion(text);
            return new { path = full, kind = "xml", parts = new object[] { new { version, xml = text, images = Array.Empty<object>() } }, json = (string?)null };
        }

        var doc = RibbonPackage.Load(full);
        return new { path = full, kind = "workbook", parts = ToPartDtos(doc), json = (string?)null };
    }

    /// <summary>
    /// ほかのプログラム（ふつうは Excel）がファイルを開いていれば、message で断る。
    /// 共有違反のときだけを「開かれている」とみなす（ないファイルや権限がないときは、その理由のまま伝える）。
    /// </summary>
    private static void ThrowIfOpenElsewhere(string path, string message)
    {
        try
        {
            using var _ = File.Open(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        }
        catch (IOException ex) when (IsSharingViolation(ex))
        {
            throw new UserFacingException(message, ex);
        }
    }

    /// <summary>保存ダイアログを出してテキストを書き出す（.sash.json）。キャンセル時は null。</summary>
    private async Task<object?> ExportTextAsync(ExportRequest req)
    {
        using var dialog = new SaveFileDialog
        {
            FileName = req.DefaultName,
            Filter = string.IsNullOrEmpty(req.Filter) ? L("すべてのファイル (*.*)|*.*", "All files (*.*)|*.*") : req.Filter,
            OverwritePrompt = true,
        };
        if (dialog.ShowDialog(owner) != DialogResult.OK)
        {
            return null;
        }

        var fileName = dialog.FileName;
        await Task.Run(() => File.WriteAllText(fileName, req.Content, new System.Text.UTF8Encoding(encoderShouldEmitUTF8Identifier: false)));
        return fileName;
    }

    private object RecentFiles() =>
        settings.Load().RecentFiles.Select(p => new { path = p, exists = File.Exists(p) }).ToList();

    private object? RemoveRecent(PathRequest req)
    {
        settings.RemoveRecent(req.Path);
        return null;
    }

    // ---- アイコン ----

    private object? IconsFromExecutable()
    {
        using var dialog = new OpenFileDialog
        {
            // .icl は 16 ビットの NE 形式で LoadLibraryEx では読めないので、候補に出さない
            Filter = L("アイコンを含むファイル (*.exe;*.dll;*.ocx;*.cpl)|*.exe;*.dll;*.ocx;*.cpl|すべてのファイル (*.*)|*.*", "Files with icons (*.exe;*.dll;*.ocx;*.cpl)|*.exe;*.dll;*.ocx;*.cpl|All files (*.*)|*.*"),
            Title = L("アイコンを取り出すファイルを選ぶ", "Choose a file to extract icons from"),
        };
        if (dialog.ShowDialog(owner) != DialogResult.OK)
        {
            return null;
        }

        var icons = IconExtractor.Extract(dialog.FileName);
        return new
        {
            fileName = Path.GetFileNameWithoutExtension(dialog.FileName),
            icons = icons.Select(i => new { name = i.Name, base64 = Convert.ToBase64String(i.Ico) }),
        };
    }

    // ---- 更新 ----

    private object UpdateStatus()
    {
        var (source, policy) = SafeSource();
        return new
        {
            current = UpdateService.CurrentVersionText,
            checkOnStartup = _update.ShouldCheckOnStartup(),
            source,
            managedByAdmin = policy?.Source is not null || policy?.CheckOnStartup is not null || policy?.Disabled == true,
            logPath = Path.Combine(AppPaths.Root, "logs", "update.log"),
        };
    }

    private (string Source, UpdatePolicy? Policy) SafeSource()
    {
        try
        {
            var (s, p) = _update.ResolveSource();
            return (s.Location, p);
        }
        catch (ArgumentException ex)
        {
            return (ex.Message, null);
        }
    }

    private async Task<object> CheckUpdateAsync()
    {
        var (result, release) = await _update.CheckAsync();
        _lastRelease = result.Status == "available" ? release : null;
        return result;
    }

    private async Task<object?> InstallUpdateAsync()
    {
        var release = _lastRelease ?? throw new InvalidOperationException(L("先に更新を確認してください。", "Check for updates first."));
        await _update.InstallAsync(release, closeWindow);
        return null;
    }

    /// <summary>リリースのページや共有フォルダを開く。https の URL と、存在するフォルダだけを開く。</summary>
    private static object? OpenPage(UrlRequest req)
    {
        var target = req.Url;
        var ok = (Uri.TryCreate(target, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps) || Directory.Exists(target);
        if (!ok)
        {
            throw new InvalidOperationException(L("開けない場所です。", "This location cannot be opened."));
        }

        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(target) { UseShellExecute = true });
        return null;
    }

    // ---- アイコンライブラリ（仕様書 §6.4） ----

    private Sash.Core.Library.IconLibrary Library()
    {
        var path = settings.Load().IconLibraryPath;
        return new Sash.Core.Library.IconLibrary(string.IsNullOrWhiteSpace(path) ? AppPaths.Icons : path);
    }

    private object LibraryList()
    {
        var lib = Library();
        var favorites = settings.Load().IconFavorites.ToHashSet(StringComparer.Ordinal);
        var icons = new List<object>();
        // 前の版があるか（［前の版に戻す］の出し分け）は、共有フォルダでアイコンごとに問い合わせず、1 回の列挙で調べる
        var all = lib.List();
        // 前に止まった保存の回復が済んでいないアイコンは、前の版を「準備中」として、戻せなくする
        var preparing = lib.PreparingIds();
        var previous = lib.PreviousIds(all);
        foreach (var i in all)
        {
            byte[] png;
            try
            {
                png = lib.ReadPng(i.Id);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException)
            {
                // 共有フォルダで別の人が消している途中など。1 つ読めないだけで一覧全体を失敗させない
                continue;
            }

            icons.Add(new
            {
                id = i.Id,
                name = i.Name,
                tags = i.Tags,
                createdAt = i.CreatedAt,
                hasSource = i.SourceName is not null,
                favorite = favorites.Contains(i.Id),
                hasPrevious = previous.Contains(i.Id) && !preparing.Contains(i.Id),
                previousPreparing = preparing.Contains(i.Id),
                png = Convert.ToBase64String(png),
            });
        }

        return new { root = lib.Root, icons };
    }

    private object? LibraryGet(IdRequest req)
    {
        // 中身と revision は、同じ 1 回の読み取りから作る（別々に読むと、間にほかの人が上書きしたとき、古い中身に新しい revision が付く）
        var d = Library().ReadDetail(req.Id);
        if (d is null)
        {
            return null;
        }

        return new
        {
            id = d.Icon.Id,
            name = d.Icon.Name,
            tags = d.Icon.Tags,
            png = Convert.ToBase64String(d.Png),
            source = d.Source is null ? null : Convert.ToBase64String(d.Source),
            sourceName = d.Icon.SourceName,
            sourceContentType = d.Icon.SourceContentType,
            options = d.Icon.Options,
            revision = d.Revision,
            hasPrevious = d.HasPrevious,
            // 前回の保存が途中で止まっていて、回復できない（次に開くとき、もう一度回復を試みる）
            pending = d.Pending,
            // ほかで保存中（錠が取れない）。回復できないのではなく、待てば済む
            busy = d.Busy,
            // 回復待ちのとき、「今の状態を使う」を選べるか（今の本体が記録済みの版と一致するか）
            canKeepCurrent = d.CanKeepCurrent,
        };
    }

    private object LibrarySave(LibrarySaveRequest req)
    {
        var options = req.Options is { ValueKind: JsonValueKind.Object } o ? System.Text.Json.Nodes.JsonNode.Parse(o.GetRawText()) as System.Text.Json.Nodes.JsonObject : null;
        var icon = Library().Add(req.Name, req.Tags ?? [], Convert.FromBase64String(req.Png),
            string.IsNullOrEmpty(req.Source) ? null : Convert.FromBase64String(req.Source), req.SourceName, req.SourceContentType, options);
        return new { id = icon.Id, revision = Library().Revision(icon.Id) };
    }

    private static System.Text.Json.Nodes.JsonObject? ToJsonObject(JsonElement? o) =>
        o is { ValueKind: JsonValueKind.Object } e ? System.Text.Json.Nodes.JsonNode.Parse(e.GetRawText()) as System.Text.Json.Nodes.JsonObject : null;

    /// <summary>上書き保存（SPEC §26.1）。衝突・権限なしなどは例外にせず、理由つきの結果で返す（UI が別のアイコンとして保存へ誘導する）。</summary>
    private object LibraryReplace(LibraryReplaceRequest req)
    {
        var r = Library().Replace(req.Id, req.Revision, Convert.FromBase64String(req.Png),
            string.IsNullOrEmpty(req.Source) ? null : Convert.FromBase64String(req.Source), req.SourceName, req.SourceContentType, ToJsonObject(req.Options), req.Name, req.Tags);
        return new { ok = r.Ok, revision = r.Revision, reason = r.Reason, pending = r.Pending };
    }

    private object LibraryRestorePrevious(LibraryRestoreRequest req)
    {
        var r = Library().RestorePrevious(req.Id, req.Revision);
        return new { ok = r.Ok, revision = r.Revision, reason = r.Reason, pending = r.Pending };
    }

    /// <summary>回復待ちのアイコンの出口：再試行・現在の本体を採用・退避の版に戻す（SPEC §26.1）。</summary>
    private object LibraryResolve(LibraryResolveRequest req)
    {
        var choice = req.Choice switch
        {
            "keepCurrent" => Sash.Core.Library.IconLibrary.ResolveChoice.KeepCurrent,
            "restoreSaved" => Sash.Core.Library.IconLibrary.ResolveChoice.RestoreSaved,
            _ => Sash.Core.Library.IconLibrary.ResolveChoice.Retry,
        };
        var r = Library().Resolve(req.Id, choice);
        return new { ok = r.Ok, revision = r.Revision, reason = r.Reason, pending = r.Pending };
    }

    private object LibraryProbe()
    {
        var p = Library().Probe();
        return new { root = p.Root, exists = p.Exists, writable = p.Writable, network = p.Network };
    }

    private object LibraryUpdate(LibraryUpdateRequest req) => Library().Update(req.Id, req.Name, req.Tags);

    private object? LibraryDelete(IdRequest req)
    {
        Library().Delete(req.Id);
        settings.Update(s => s with { IconFavorites = s.IconFavorites.Where(f => f != req.Id).ToList() });
        return null;
    }

    private object? ChooseLibraryFolder()
    {
        using var dialog = new FolderBrowserDialog
        {
            Description = L("アイコンライブラリの場所（共有フォルダも選べます）", "Icon library location (a shared folder can be used)"),
            UseDescriptionForTitle = true,
            SelectedPath = Library().Root,
        };
        if (dialog.ShowDialog(owner) != DialogResult.OK)
        {
            return null;
        }

        settings.Update(s => s with { IconLibraryPath = dialog.SelectedPath });
        return dialog.SelectedPath;
    }

    private object ToggleFavorite(IdRequest req)
    {
        var next = settings.Update(s => s with
        {
            IconFavorites = s.IconFavorites.Contains(req.Id) ? s.IconFavorites.Where(f => f != req.Id).ToList() : [.. s.IconFavorites, req.Id],
        });
        return next.IconFavorites.Contains(req.Id);
    }

    // ---- レシピ ----

    private object? SaveRecipe(JsonElement? body)
    {
        if (body is not { ValueKind: JsonValueKind.Object } b || System.Text.Json.Nodes.JsonNode.Parse(b.GetRawText()) is not System.Text.Json.Nodes.JsonObject obj)
        {
            throw new InvalidOperationException(L("レシピの内容が不正です。", "The recipe is invalid."));
        }

        recipes.Save(obj);
        return null;
    }

    private object? DeleteRecipe(IdRequest req)
    {
        recipes.Delete(req.Id);
        return null;
    }

    // ---- 未保存の編集の退避（仕様書 §23.2） ----

    private readonly RecoveryStore _recovery = new(AppPaths.Recovery);

    /// <summary>退避を書く。退避は保険なので、書けなくても UI には失敗として返す（UI は編集を止めず、ログに残すだけ）。</summary>
    private object? RecoveryWrite(RecoveryWriteRequest req)
    {
        _recovery.Write(req.Path, req.EditCount, req.Parts.Select(p => new RecoveryPart(
            p.Version, p.Xml, p.AddImages.Select(i => new RecoveryImage(i.Id, i.DataUrl)).ToList(), p.RemoveImages, p.AddImageIds)).ToList());
        return null;
    }

    /// <summary>退避を読む。元のファイルが退避より後に変わっているか（fileNewer）も添える。</summary>
    private object? RecoveryRead(PathRequest req) =>
        _recovery.Read(req.Path) is { } e
            ? new { e.Path, e.SavedAt, e.EditCount, e.Parts, FileNewer = _recovery.IsFileNewer(e.Path, e.SavedAt) }
            : null;

    private object? RecoveryDelete(PathRequest req)
    {
        _recovery.Delete(req.Path);
        return null;
    }

    /// <summary>退避の一覧。古いものと壊れたものは、ここで掃除する。</summary>
    private object RecoveryList() => _recovery.List();

    // ---- 設定 ----

    private static SettingsDto ToDto(AppSettings s) =>
        new(s.Theme, s.XmlOnTop, s.IconSize, s.RibbonErrorsHintShown, s.CallbackPattern, s.CallbackShared, s.CallbackSharedPattern, s.CallbackModule, s.Language, string.IsNullOrWhiteSpace(s.IconLibraryPath) ? AppPaths.Icons : s.IconLibraryPath, s.UpdateCheckOnStartup, s.UpdateSource, s.AutoRecovery, s.DetectExternalChanges);

    private SettingsDto SetSettings(SettingsDto patch) => ToDto(SettingsLanguage.Apply(settings.Update(s => s with
    {
        Theme = patch.Theme is "system" or "light" or "dark" ? patch.Theme : s.Theme,
        XmlOnTop = patch.XmlOnTop ?? s.XmlOnTop,
        IconSize = patch.IconSize is 32 or 64 ? patch.IconSize.Value : s.IconSize,
        RibbonErrorsHintShown = patch.RibbonErrorsHintShown ?? s.RibbonErrorsHintShown,
        CallbackPattern = string.IsNullOrWhiteSpace(patch.CallbackPattern) ? s.CallbackPattern : patch.CallbackPattern,
        CallbackShared = patch.CallbackShared ?? s.CallbackShared,
        CallbackSharedPattern = string.IsNullOrWhiteSpace(patch.CallbackSharedPattern) ? s.CallbackSharedPattern : patch.CallbackSharedPattern,
        CallbackModule = string.IsNullOrWhiteSpace(patch.CallbackModule) ? s.CallbackModule : patch.CallbackModule,
        Language = patch.Language is "ja" or "en" ? patch.Language : s.Language,
        UpdateCheckOnStartup = patch.UpdateCheckOnStartup ?? s.UpdateCheckOnStartup,
        UpdateSource = patch.UpdateSource is null ? s.UpdateSource : ValidSource(patch.UpdateSource),
        AutoRecovery = patch.AutoRecovery ?? s.AutoRecovery,
        DetectExternalChanges = patch.DetectExternalChanges ?? s.DetectExternalChanges,
    })));


    // ---- Excel ----

    private async Task<object> ApplyAsync(ApplyRequest req)
    {
        RequirePath(req.Path);
        ThrowIfMacroRunning();
        var path = CheckWritable(req.Path);
        var changes = ToChanges(req.Parts);
        var service = Backups();
        string? backup = null;

        // バックアップと書き込みは分けて渡す。書き込みはロックが外れるまでやり直されるが、バックアップは 1 回だけ取る
        void Backup() => backup = service.Backup(path);
        void Write() => RibbonPackage.Save(path, changes);

        if (!ExcelInstalled)
        {
            await Task.Run(() =>
            {
                Backup();
                Write();
            });
            return new { status = "written", message = L("Excel が見つからないため、ファイルに書き込みました", "Excel was not found, so the changes were written to the file"), backup };
        }

        var result = await excel.Value.ApplyAsync(path, req.SaveIfDirty, Backup, Write, req.ActivateTab);
        return new
        {
            status = result.Status switch
            {
                ApplyStatus.Applied => "applied",
                ApplyStatus.Written => "written",
                ApplyStatus.NeedsSave => "needsSave",
                _ => "blocked",
            },
            message = result.Message,
            backup,
        };
    }

    // ---- バックアップ（仕様書 §5.1） ----
    //
    // 要求と応答の形（UI の bridge.ts 側はまだない。つなぐときはこれに合わせる）:
    //   "backup.list"    要求 { path: string }
    //                    応答 { path: string; createdAt: string（ISO 8601）; size: number }[]（新しい順）
    //   "backup.restore" 要求 { path: string; backupPath: string }
    //                    応答 { backup: string | null }（戻す前に取った、今のファイルのバックアップ。今のファイルがなければ null）
    // backupPath は backup.list が返したもの（そのブックのバックアップのフォルダの中のもの）だけを受け付ける。
    // Excel でブックを開いているときは戻さずに断る（開き直しはしない）。

    private object BackupList(PathRequest req) =>
        Backups().ListEntries(Path.GetFullPath(RequirePath(req.Path)))
            .Select(e => new { path = e.Path, createdAt = e.CreatedAt, size = e.Size })
            .ToList();

    private object BackupRestore(BackupRestoreRequest req)
    {
        var target = Path.GetFullPath(RequirePath(req.Path));
        if (!RibbonPackage.IsSupported(target))
        {
            throw new UserFacingException(L(".xlsm / .xlam / .xltm / .xlsb のみ戻せます。", "Only .xlsm / .xlam / .xltm / .xlsb files can be restored."));
        }

        var service = Backups();
        if (!service.IsBackupOf(req.BackupPath, target))
        {
            throw new UserFacingException(L("指定されたファイルは、このブックのバックアップではありません。", "The specified file is not a backup of this workbook."));
        }

        if (ExcelInstalled && File.Exists(target))
        {
            ThrowIfOpenElsewhere(target, L("Excel でこのブックが開かれているため戻せません。Excel でブックを閉じてからやり直してください。", "This workbook is open in Excel and cannot be restored. Close it in Excel and try again."));
        }

        try
        {
            return new { backup = service.Restore(req.BackupPath, target) };
        }
        catch (IOException ex) when (IsSharingViolation(ex))
        {
            // 共通の文言は「反映（F5）を使う」を勧めるが、復元は反映では代われないので、閉じてからのやり直しだけを案内する
            throw new UserFacingException(L("ブックかバックアップが別のプログラム（Excel など）で開かれているため、戻せません。開いているプログラムでファイルを閉じてからやり直してください。",
                "The workbook or the backup is open in another program (such as Excel) and cannot be restored. Close the file in that program and try again."), ex);
        }
    }

    private ExcelService RequireExcel() =>
        ExcelInstalled ? excel.Value : throw new InvalidOperationException(L("Excel が見つからないため、VBA を読み書きできません。", "Excel was not found, so VBA cannot be read or written."));

    private async Task<object> ReadVbaAsync(PathRequest req)
    {
        RequirePath(req.Path);
        if (!ExcelInstalled)
        {
            return new { status = "noExcel", modules = Array.Empty<object>() };
        }

        ThrowIfMacroRunning();
        var r = await excel.Value.ReadVbaAsync(req.Path);
        return new
        {
            status = r.Status switch
            {
                VbaReadStatus.Ok => "ok",
                VbaReadStatus.NotOpen => "notOpen",
                VbaReadStatus.TrustDenied => "trustDenied",
                _ => "locked",
            },
            modules = r.Modules.Select(m => new { name = m.Name, type = m.Type, code = m.Code }),
        };
    }

    private async Task<object> InsertVbaAsync(VbaInsertRequest req) =>
        await RequireVbaExcel(req.Path).InsertVbaAsync(req.Path, req.Module, req.Code, req.DocumentModule);

    /// <summary>VBE で Sub の宣言行を表示する（仕様書 §18.5）。</summary>
    private async Task<object> RevealVbaAsync(VbaRevealRequest req) =>
        await RequireVbaExcel(req.Path).RevealVbaAsync(req.Path, req.Module, req.Procedure);

    private async Task<object> ReplaceLineAsync(VbaReplaceRequest req) =>
        await RequireVbaExcel(req.Path).ReplaceVbaLineAsync(req.Path, req.Module, req.Line, req.Expected, req.Replacement);

    /// <summary>VBA を読み書きする要求の入り口：パスがあり、Excel があり、マクロを実行中でないこと。</summary>
    private ExcelService RequireVbaExcel(string? path)
    {
        RequirePath(path);
        var service = RequireExcel();
        service.ThrowIfMacroRunning();
        return service;
    }

    /// <summary>
    /// ファイルのパスが空なら断る（サンプルなど、ファイルのないセッションから届いた要求）。
    /// UI でも押せないようにしているが、空のパスでブックやバックアップを探させないよう、ホストでも確かめる。
    /// </summary>
    private static string RequirePath(string? path) =>
        string.IsNullOrWhiteSpace(path)
            ? throw new UserFacingException(L("このファイルは保存されていない（サンプルなど）ため、この操作はできません。名前を付けて保存したファイルで行ってください。",
                "This file has not been saved (for example, the sample), so this action is not available. Use a saved file."))
            : path;

    /// <summary>Excel でマクロを実行中なら、Excel を使う要求をすぐに断る（COM のスレッドがふさがっているため）。</summary>
    private void ThrowIfMacroRunning()
    {
        if (ExcelInstalled && excel.IsValueCreated)
        {
            excel.Value.ThrowIfMacroRunning();
        }
    }

    /// <summary>Excel のウィンドウの幅を合わせる（仕様書 §18.1）。Excel がない PC では理由を返す。</summary>
    private async Task<object> SetWindowWidthAsync(WindowWidthRequest req)
    {
        if (!ExcelInstalled)
        {
            throw new UserFacingException(L("Excel が見つからないため、ウィンドウの幅を合わせられません。", "Excel was not found, so the window width cannot be set."));
        }

        ThrowIfMacroRunning();
        // 空のパスは「指定なし」とみなす（サンプルのときは起動中の最初の Excel を合わせる）
        var path = string.IsNullOrWhiteSpace(req.Path) ? null : req.Path;
        var r = await excel.Value.SetWindowWidthAsync(path, req.Width, req.Scale);
        return new { points = r.Points, logicalWidth = r.LogicalWidth, workAreaWidth = r.WorkAreaWidth, workbook = r.Workbook, actualWidth = r.ActualWidth, expectedWidth = r.ExpectedWidth };
    }

    /// <summary>開いているブックのマクロを実行する（試しに押す。仕様書 §18.4）。</summary>
    private async Task<object> RunMacroAsync(RunMacroRequest req)
    {
        if (!ExcelInstalled)
        {
            throw new UserFacingException(L("Excel が見つからないため、マクロを実行できません。", "Excel was not found, so the macro cannot be run."));
        }

        RequirePath(req.Path);
        // argument は VBA を読めないときだけ使う呼び方（UI が XML のコールバックの形から決める）。読めるときはホストが宣言から決める
        MacroCallShape? argument = req.Argument switch
        {
            "none" => MacroCallShape.NoArguments,
            "control" => MacroCallShape.RibbonControl,
            "unsupported" => MacroCallShape.Unsupported,
            _ => null,
        };
        return await excel.Value.RunMacroAsync(req.Path, req.Macro, argument);
    }

    private async Task<object> ImageMsoAsync(ImageMsoRequest req)
    {
        var size = req.Size is >= 16 and <= 128 ? req.Size : 32;

        // Excel がない PC でも、前に取り込んだキャッシュ（Excel をアンインストールした、など）があれば使う。
        // キャッシュにない名前は結果に含めない（存在しないと決めつけず、Lint の警告も出さない）
        var images = ExcelInstalled
            ? await excel.Value.GetImageMsoAsync(req.Names ?? [], size)
            : await Task.Run(() => iconCache.Lookup(req.Names ?? [], size).Found);
        return images.ToDictionary(kv => kv.Key, kv => kv.Value is null ? null : Convert.ToBase64String(kv.Value));
    }

    // ---- imageMso の取り込み（仕様書 §17.7） ----

    private static ImageMsoPrefetch CreatePrefetch(ImageMsoCache cache, Action<object> post)
    {
        var prefetch = new ImageMsoPrefetch(cache, AppLog.Write, () => InstalledExcelVersion.Value);
        prefetch.Changed += status =>
        {
            var dto = PrefetchStatus(status);
            post(new { @event = "iconPrefetch", dto.State, dto.Done, dto.Total, dto.Size, dto.Failed, dto.Cached, dto.Message, dto.Cancelled });
        };
        return prefetch;
    }

    /// <summary>取り込みの状態を UI 向けにする。Excel がなくキャッシュもなければ unavailable（取り込めない）。</summary>
    private static PrefetchStatusDto PrefetchStatus(ImageMsoPrefetchStatus s)
    {
        var state = s.State == "none" && !ExcelInstalled && s.Cached == 0 ? "unavailable" : s.State;
        // キャッシュの版は取り込んだ Excel（Application.Version と Build）から、いまの版は EXCEL.EXE のファイルの版から読む。
        // 形が違っても同じ Excel を「更新された」と言い続けないよう、メジャー.マイナー.ビルドにそろえて比べる
        var current = ImageMsoCache.NormalizeExcelVersion(InstalledExcelVersion.Value);
        var cachedVersion = ImageMsoCache.NormalizeExcelVersion(s.ExcelVersion);
        var outdated = state == "done" && cachedVersion is not null && current is not null && !ImageMsoCache.SameExcelVersion(cachedVersion, current);
        return new PrefetchStatusDto(state, s.Done, s.Total, s.Size, s.Failed, s.Cached, cachedVersion, s.CachedAt, s.Message, ExcelInstalled, current, outdated, s.Cancelled);
    }

    private PrefetchStatusDto PrefetchStart(PrefetchStartRequest req)
    {
        if (!ExcelInstalled)
        {
            throw new UserFacingException(L("Excel が見つからないため、アイコンを取り込めません。", "Excel was not found, so the icons cannot be imported."));
        }

        // マクロの実行中は始めない（取り込みの Excel の起動と、マクロでふさがった COM のスレッドを取り合うため）
        ThrowIfMacroRunning();

        // すでに実行中なら、そのまま進み具合を返す
        _prefetch.Start(req.Names ?? [], req.Sizes, req.Force ?? false, excel.Value.CreateBulkSource());
        return PrefetchStatus(_prefetch.GetStatus());
    }

    private PrefetchStatusDto PrefetchCancel()
    {
        _prefetch.Cancel();
        return PrefetchStatus(_prefetch.GetStatus());
    }

    /// <summary>ウィンドウを閉じるときに、取り込みを止める。</summary>
    public void Shutdown() => _prefetch.Cancel();

    /// <summary>タイトルバーの明暗を画面のテーマに合わせる（Windows が描く部分は WebView2 のテーマが届かないため）。</summary>
    private object? SetTitleBarTheme(TitleBarRequest req)
    {
        TitleBarTheme.Apply(owner.Handle, req.Dark);
        return null;
    }

    // ---- 要求の型 ----

    private sealed record TitleBarRequest(bool Dark);

    private sealed record PathRequest(string Path);

    private sealed record UiLogRequest(string? Level, string Message, string? Stack);

    private sealed record IdRequest(string Id);

    private sealed record UrlRequest(string Url);

    private sealed record LibrarySaveRequest(string Name, IReadOnlyList<string>? Tags, string Png, string? Source, string? SourceName, string? SourceContentType, JsonElement? Options);

    private sealed record LibraryReplaceRequest(string Id, string Revision, string Png, string? Source, string? SourceName, string? SourceContentType, JsonElement? Options, string? Name, IReadOnlyList<string>? Tags);

    private sealed record LibraryRestoreRequest(string Id, string Revision);

    private sealed record LibraryResolveRequest(string Id, string Choice);

    private sealed record LibraryUpdateRequest(string Id, string? Name, IReadOnlyList<string>? Tags);

    private sealed record ExportRequest(string DefaultName, string Filter, string Content);

    private sealed record ImageDto(string Id, string Base64);

    private sealed record PartDto(CustomUIVersion Version, string Xml, IReadOnlyList<ImageDto> AddImages, IReadOnlyList<string> RemoveImages);

    private sealed record RecoveryImageDto(string Id, string DataUrl);

    private sealed record RecoveryPartDto(CustomUIVersion Version, string Xml, IReadOnlyList<RecoveryImageDto> AddImages, IReadOnlyList<string> RemoveImages, IReadOnlyList<string>? AddImageIds = null);

    private sealed record RecoveryWriteRequest(string Path, int EditCount, IReadOnlyList<RecoveryPartDto> Parts);

    private sealed record SaveRequest(string Path, IReadOnlyList<PartDto> Parts);

    private sealed record BackupRestoreRequest(string Path, string BackupPath);

    private sealed record ApplyRequest(string Path, IReadOnlyList<PartDto> Parts, bool SaveIfDirty, string? ActivateTab = null);

    private sealed record ImageMsoRequest(IReadOnlyList<string> Names, int Size);

    private sealed record LabelsRequest(IReadOnlyList<string> Ids);

    private sealed record PrefetchStartRequest(IReadOnlyList<string>? Names, IReadOnlyList<int>? Sizes, bool? Force);

    /// <summary>icons.prefetchStatus の応答（ui/src/bridge.ts の IconPrefetchStatus）。</summary>
    private sealed record PrefetchStatusDto(
        string State,
        int Done,
        int Total,
        int Size,
        int Failed,
        int Cached,
        string? ExcelVersion,
        DateTimeOffset? CachedAt,
        string? Message,
        bool ExcelInstalled,
        string? CurrentExcelVersion,
        bool Outdated,
        bool Cancelled);

    private sealed record VbaInsertRequest(string Path, string Module, string Code, bool DocumentModule);

    private sealed record VbaRevealRequest(string Path, string Module, string Procedure);

    /// <summary>width は拡大率をかける前の画面の幅（物理 px）、scale は拡大率（1.5 = 150%）。Path があればそのブックの Excel を対象にする。</summary>
    private sealed record WindowWidthRequest(int Width, double Scale, string? Path = null);

    /// <summary>ControlId はどのコントロールから押したかの記録用（いまは使わない。将来、ログや IRibbonControl の代わりに使う余地を残す）。</summary>
    private sealed record RunMacroRequest(string Path, string Macro, string? ControlId = null, string? Argument = null);

    private sealed record VbaReplaceRequest(string Path, string Module, int Line, string Expected, string Replacement);

    internal sealed record SettingsDto(
        string? Theme,
        bool? XmlOnTop,
        int? IconSize,
        bool? RibbonErrorsHintShown,
        string? CallbackPattern,
        bool? CallbackShared,
        string? CallbackSharedPattern,
        string? CallbackModule,
        string? Language,
        string? IconLibraryPath,
        bool? UpdateCheckOnStartup,
        string? UpdateSource,
        bool? AutoRecovery,
        bool? DetectExternalChanges);

    /// <summary>更新の確認先として使えるかを確かめる（http などはここで断る）。</summary>
    private static string ValidSource(string text)
    {
        Sash.Core.Update.UpdateSource.Parse(text);
        return text.Trim();
    }
}
