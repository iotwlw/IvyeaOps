// Samz 智能体精简版。Windows 自带 .NET Framework，双击交互或以 --stdio 方式连接。
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Web.Script.Serialization;

class Client
{
    static readonly string Dir = AppDomain.CurrentDomain.BaseDirectory;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly Encoding Utf = new UTF8Encoding(false);
    static string[] config;
    static int serial;
    static bool Verify(object sender, X509Certificate cert, X509Chain chain, SslPolicyErrors errors)
    {
        if (cert == null || (errors & SslPolicyErrors.RemoteCertificateNameMismatch) != 0) return false;
        using (var sha = SHA256.Create())
        using (var leaf = new X509Certificate2(cert))
        {
            var pin = BitConverter.ToString(sha.ComputeHash(leaf.RawData)).Replace("-", "");
            return DateTime.Now >= leaf.NotBefore && DateTime.Now <= leaf.NotAfter &&
                   String.Equals(config[1], pin, StringComparison.OrdinalIgnoreCase);
        }
    }

    static string Post(string message)
    {
        var req = (HttpWebRequest)WebRequest.Create(config[0]);
        req.AllowAutoRedirect = false;
        req.Proxy = null;
        req.Method = "POST";
        req.Timeout = 35000;
        req.ReadWriteTimeout = 35000;
        req.ContentType = "application/json";
        req.Accept = "application/json, text/event-stream";
        req.Headers["Authorization"] = "Bearer " + config[2];
        req.ServerCertificateValidationCallback = Verify;
        var body = Utf.GetBytes(message);
        req.ContentLength = body.Length;
        using (var stream = req.GetRequestStream()) stream.Write(body, 0, body.Length);
        using (var res = (HttpWebResponse)req.GetResponse())
        using (var reader = new StreamReader(res.GetResponseStream(), Utf))
        {
            if (res.StatusCode == HttpStatusCode.Accepted) return "";
            if (res.StatusCode != HttpStatusCode.OK) throw new InvalidDataException();
            return reader.ReadToEnd();
        }
    }

    static string Error(Exception ex)
    {
        var web = ex as WebException;
        if (web != null && web.Response is HttpWebResponse)
        {
            using (var response = (HttpWebResponse)web.Response)
                return "内网服务拒绝请求，HTTP " + (int)response.StatusCode + "。请检查接入凭证。";
        }
        return "无法连接智能体，请检查办公内网、证书及客户端配置。";
    }

    static void Bridge()
    {
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            object id = null;
            try
            {
                var obj = Json.Deserialize<Dictionary<string, object>>(line);
                obj.TryGetValue("id", out id);
                var reply = Post(line);
                if (reply.Length > 0 && id != null)
                    Console.WriteLine(reply.Replace("\r", "").Replace("\n", ""));
            }
            catch (Exception ex)
            {
                if (id != null) Console.WriteLine(Json.Serialize(new {
                    jsonrpc = "2.0", id, error = new {code = -32000, message = Error(ex)}
                }));
            }
        }
    }

    static Dictionary<string, object> Rpc(string method, object args)
    {
        var body = new {jsonrpc = "2.0", id = ++serial, method, @params = args};
        var result = Json.Deserialize<Dictionary<string, object>>(Post(Json.Serialize(body)));
        return (Dictionary<string, object>)result["result"];
    }

    static Dictionary<string, object> Call(string name, object args)
    {
        var result = Rpc("tools/call", new {name, arguments = args});
        if (result.ContainsKey("structuredContent"))
            return (Dictionary<string, object>)result["structuredContent"];
        var contents = (System.Collections.IList)result["content"];
        var text = (string)((Dictionary<string, object>)contents[0])["text"];
        if (result.ContainsKey("isError") && (bool)result["isError"])
            throw new InvalidOperationException(text);
        return Json.Deserialize<Dictionary<string, object>>(text);
    }

    static void ShowConfig()
    {
        var command = Path.Combine(Dir, "Samz.exe");
        var entry = new { command, args = new[] { "--stdio" } };
        var json = Json.Serialize(new { mcpServers = new Dictionary<string, object> { { "samz-lite", entry } } });
        Console.WriteLine("\n" + json);
    }

    static void Chat()
    {
        Console.Title = "Samz | 内网智能体";
        Console.ForegroundColor = ConsoleColor.Cyan;
        Console.WriteLine("\n  Samz   /   内网智能体      Codex · 本地模型\n");
        Console.ResetColor();
        Rpc("initialize", new {protocolVersion = "2025-06-18", capabilities = new {},
                               clientInfo = new {name = "samz-lite", version = "1.0"}});
        Post(Json.Serialize(new {jsonrpc = "2.0", method = "notifications/initialized"}));
        Console.WriteLine("  已连接。直接输入问题即可追问。输入 /new 开始新话题，/exit 退出。");
        Console.WriteLine("  /csv 文件路径  附上 UTF-8 表格    /save  保存上次回答    /cancel  取消当前任务");
        Console.WriteLine("  /mcp  显示本机 MCP 接入配置，可直接复制");
        Console.WriteLine("  仅处理你提交的内容。提交业务资料前请确认所在工具也获准访问。");
        string last = "", csv = "", pending = "";
        for (;;)
        {
            Console.ForegroundColor = ConsoleColor.Green;
            Console.Write("\n  你 › ");
            Console.ResetColor();
            var text = Console.ReadLine();
            if (text == null || text == "/exit") return;
            if (String.IsNullOrWhiteSpace(text)) continue;
            try
            {
                if (text == "/mcp") { ShowConfig(); continue; }
                if (text == "/new") { last = ""; csv = ""; Console.WriteLine("  已开启新话题。"); continue; }
                if (text == "/save")
                {
                    if (last == "") { Console.WriteLine("  暂无已完成的回答。"); continue; }
                    var file = Call("codex_files", new {task_id = last});
                    var path = Path.Combine(Dir, "samz-" + last + ".md");
                    using (var writer = new StreamWriter(new FileStream(path, FileMode.CreateNew), Utf))
                        writer.Write(file["content"]);
                    Console.WriteLine("  已保存 " + path);
                    continue;
                }
                if (text.StartsWith("/csv "))
                {
                    var path = text.Substring(5).Trim().Trim('"');
                    if (!String.Equals(Path.GetExtension(path), ".csv", StringComparison.OrdinalIgnoreCase)
                            || new FileInfo(path).Length > 240000) throw new InvalidDataException();
                    var data = File.ReadAllText(path, new UTF8Encoding(false, true));
                    if (data.Length > 60000) throw new InvalidDataException();
                    csv = data;
                    last = "";
                    Console.WriteLine("  已附表格，请输入分析要求。");
                    continue;
                }
                if (text == "/cancel")
                {
                    if (pending != "") Call("codex_cancel", new {task_id = pending});
                    pending = "";
                    Console.WriteLine("  当前没有待处理任务。");
                    continue;
                }
                if (pending == "")
                {
                    var job = last == "" ? Call("codex_run", new {prompt = text, csv_text = csv}) :
                                           Call("codex_continue", new {task_id = last, prompt = text});
                    pending = (string)job["task_id"];
                    csv = "";
                }
                Console.Write("  正在处理，按 Esc 取消 ");
                while (true)
                {
                    if (!Console.IsInputRedirected && Console.KeyAvailable &&
                            Console.ReadKey(true).Key == ConsoleKey.Escape)
                    {
                        Call("codex_cancel", new {task_id = pending});
                        Console.WriteLine("已取消");
                        pending = "";
                        break;
                    }
                    var state = Call("codex_status", new {task_id = pending, wait_seconds = 3});
                    var status = (string)state["status"];
                    if (status == "done")
                    {
                        last = pending;
                        pending = "";
                        Console.WriteLine("\n\n" + ((string)state["answer"]).Replace("\x1b", ""));
                        break;
                    }
                    if (status != "running" && status != "queued")
                    {
                        pending = "";
                        Console.WriteLine(state.ContainsKey("error") ? state["error"] : status);
                        break;
                    }
                    Console.Write("·");
                }
            }
            catch (WebException ex) { Console.WriteLine(Error(ex)); }
            catch (InvalidOperationException ex) { pending = ""; Console.WriteLine(ex.Message); }
            catch (UnauthorizedAccessException) { Console.WriteLine("  目录权限不足，请将客户端解压到个人目录。"); }
            catch (ArgumentException) { Console.WriteLine("  请检查文件路径和 UTF-8 编码。"); }
            catch (IOException) { Console.WriteLine("  请检查 CSV 编码、文件大小、读写权限或同名报告。"); }

        }
    }

    static int Main(string[] args)
    {
        bool stdio = args.Length > 0 && args[0] == "--stdio";
        try
        {
            Console.OutputEncoding = Utf;
            if (stdio || Console.IsInputRedirected) Console.InputEncoding = Utf;
            config = File.ReadAllLines(Path.Combine(Dir, "client.conf"), Utf);
            if (config.Length != 3 || new Uri(config[0]).Scheme != "https") throw new InvalidDataException();
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            ServicePointManager.Expect100Continue = false;
            if (stdio) Bridge(); else Chat();
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(Error(ex));
            if (!stdio && !Console.IsInputRedirected) Console.ReadLine();
            return 1;
        }
    }
}
