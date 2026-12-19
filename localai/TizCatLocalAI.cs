// TizCat Local AI helper: the small Windows program behind Yuzal's local AI.
//
// Yuzal is an extension, and an extension may not look at the hardware, write
// large files where it likes, or start programs. This helper does those three
// things for her and nothing else:
//   - reads this PC's memory, processor, graphics cards and free disk space,
//     only when the person has said yes;
//   - downloads the AI engine (llama.cpp) and the models from TizCat's own
//     GitHub releases, only the versions listed in TizCat's catalog, and
//     checks every file against the SHA-256 fingerprint the catalog gives;
//   - starts and stops the engine on 127.0.0.1, with a random key, so only
//     Yuzal can talk to it;
//   - reads the text in a screenshot with Windows' own text recognition
//     (OCR), when the person has chosen OCR under Reads.
//
// TizCat starts it through Chromium's native messaging (com.tizcat.localai):
// one JSON message in, one out, each prefixed with its length. Downloads run
// in a second copy of this program (--worker) so they go on when the panel
// is closed, and the engine runs on its own too.
//
// Built with the C# compiler that is part of every Windows 10 and 11
// (.NET Framework 4.8): see build.ps1. C# 5, so no newer syntax.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Management;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;

[assembly: AssemblyTitle("TizCat Local AI helper")]
[assembly: AssemblyProduct("TizCat")]
[assembly: AssemblyCompany("TizCat")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace TizCat.LocalAI
{
    static class Program
    {
        // Raise when the catalog needs something this helper cannot do. A
        // catalog entry with "min_helper" above this is not offered.
        // 2: OCR ("ocr").
        public const int HelperVersion = 2;

        public const string CatalogUrl =
            "https://raw.githubusercontent.com/jasonmichigan/tizcat-models/main/catalog.json";
        // Files are downloaded from TizCat's releases and nowhere else.
        public const string AllowedPrefix =
            "https://github.com/jasonmichigan/tizcat-models/releases/download/";

        public static string Root;
        public static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        static int Main(string[] args)
        {
            Json.MaxJsonLength = int.MaxValue;
            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; // TLS 1.2
            ServicePointManager.DefaultConnectionLimit = 8;
            Root = Environment.GetEnvironmentVariable("TIZCAT_LOCALAI_ROOT");
            if (string.IsNullOrEmpty(Root))
                Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                    "TizCat", "Local AI");
            Directory.CreateDirectory(Root);
            try
            {
                if (args.Length >= 2 && args[0] == "--worker")
                    return Installer.RunWorker(args[1]);
                if (args.Length >= 2 && args[0] == "--cmd")
                {
                    // For tests and support: one request on the command line,
                    // the answer on standard output.
                    var req = Json.Deserialize<Dictionary<string, object>>(args[1]);
                    Console.OutputEncoding = new UTF8Encoding(false);
                    Console.WriteLine(Json.Serialize(Handle(req)));
                    return 0;
                }
                return NativeLoop();
            }
            catch (Exception e)
            {
                Log.Write("fatal: " + e);
                return 1;
            }
        }

        // Chromium's native messaging: a 4-byte length (this machine's byte
        // order, little-endian on Windows) and that many bytes of UTF-8 JSON,
        // each way. Chromium closes standard input when Yuzal lets go.
        static int NativeLoop()
        {
            var stdin = Console.OpenStandardInput();
            var stdout = Console.OpenStandardOutput();
            var lenBuf = new byte[4];
            while (true)
            {
                if (!ReadExactly(stdin, lenBuf, 4)) return 0;
                int len = BitConverter.ToInt32(lenBuf, 0);
                if (len <= 0 || len > 16 * 1024 * 1024) return 2;
                var msg = new byte[len];
                if (!ReadExactly(stdin, msg, len)) return 0;
                Dictionary<string, object> reply;
                try
                {
                    var req = Json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(msg));
                    reply = Handle(req);
                    if (req != null && req.ContainsKey("rid")) reply["rid"] = req["rid"];
                }
                catch (Exception e)
                {
                    Log.Write("request failed: " + e);
                    reply = Fail(e.Message);
                }
                var outBytes = Encoding.UTF8.GetBytes(Json.Serialize(reply));
                stdout.Write(BitConverter.GetBytes(outBytes.Length), 0, 4);
                stdout.Write(outBytes, 0, outBytes.Length);
                stdout.Flush();
            }
        }

        static bool ReadExactly(Stream s, byte[] buf, int n)
        {
            int got = 0;
            while (got < n)
            {
                int r = s.Read(buf, got, n - got);
                if (r <= 0) return false;
                got += r;
            }
            return true;
        }

        public static Dictionary<string, object> Ok()
        {
            var d = new Dictionary<string, object>();
            d["ok"] = true;
            return d;
        }

        public static Dictionary<string, object> Fail(string why)
        {
            var d = new Dictionary<string, object>();
            d["ok"] = false;
            d["error"] = why;
            return d;
        }

        public static string Str(Dictionary<string, object> d, string key)
        {
            object v;
            if (d == null || !d.TryGetValue(key, out v) || v == null) return "";
            return Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture);
        }

        public static long Num(Dictionary<string, object> d, string key, long fallback)
        {
            object v;
            if (d == null || !d.TryGetValue(key, out v) || v == null) return fallback;
            try { return Convert.ToInt64(v, System.Globalization.CultureInfo.InvariantCulture); }
            catch { return fallback; }
        }

        static Dictionary<string, object> Handle(Dictionary<string, object> req)
        {
            string cmd = Str(req, "cmd");
            switch (cmd)
            {
                case "hello":
                {
                    var d = Ok();
                    d["version"] = HelperVersion;
                    d["root"] = Root;
                    d["installed"] = Installer.ListInstalled();
                    d["engine"] = Installer.EngineState();
                    d["server"] = Server.Status();
                    return d;
                }
                case "hardware":
                {
                    var d = Ok();
                    d["hardware"] = Hardware.Read();
                    return d;
                }
                case "catalog":
                {
                    bool fromCache;
                    string fetched;
                    var cat = Catalog.Load(Num(req, "refresh", 0) != 0, out fromCache, out fetched);
                    if (cat == null) return Fail("TizCat's list of models could not be downloaded. Check the internet connection.");
                    var d = Ok();
                    d["catalog"] = Catalog.Compatible(cat);
                    d["from_cache"] = fromCache;
                    d["fetched_at"] = fetched;
                    return d;
                }
                case "install": return Installer.Start(Str(req, "id"));
                case "progress": return Installer.Progress(Str(req, "id"));
                case "cancel": return Installer.Cancel(Str(req, "id"));
                case "remove": return Installer.Remove(Str(req, "id"));
                case "remove_all": return Installer.RemoveAll();
                case "start": return Server.Start(req);
                case "ocr": return Ocr.Read(Str(req, "image"));
                case "stop": Server.Stop(); return Ok();
                case "status":
                {
                    var d = Ok();
                    d["server"] = Server.Status();
                    return d;
                }
                case "log":
                {
                    var d = Ok();
                    d["helper"] = Log.Tail(Path.Combine(Root, "logs", "helper.log"), 6000);
                    d["engine"] = Log.Tail(Path.Combine(Root, "logs", "engine.log"), 6000);
                    return d;
                }
                default:
                    return Fail("unknown request: " + cmd);
            }
        }
    }

    static class Log
    {
        static readonly object Gate = new object();

        public static void Write(string line)
        {
            try
            {
                lock (Gate)
                {
                    string dir = Path.Combine(Program.Root, "logs");
                    Directory.CreateDirectory(dir);
                    string path = Path.Combine(dir, "helper.log");
                    if (File.Exists(path) && new FileInfo(path).Length > 2 * 1024 * 1024)
                    {
                        File.Copy(path, path + ".old", true);
                        File.Delete(path);
                    }
                    File.AppendAllText(path, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " [" +
                                       Process.GetCurrentProcess().Id + "] " + line + Environment.NewLine);
                }
            }
            catch { }
        }

        public static string Tail(string path, int chars)
        {
            try
            {
                if (!File.Exists(path)) return "";
                using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    long start = Math.Max(0, fs.Length - chars);
                    fs.Seek(start, SeekOrigin.Begin);
                    using (var sr = new StreamReader(fs, Encoding.UTF8)) return sr.ReadToEnd();
                }
            }
            catch { return ""; }
        }
    }

    // ------------------------------------------------------------------
    // What this PC has
    // ------------------------------------------------------------------
    static class Hardware
    {
        [StructLayout(LayoutKind.Sequential)]
        struct MEMORYSTATUSEX
        {
            public uint dwLength, dwMemoryLoad;
            public ulong ullTotalPhys, ullAvailPhys, ullTotalPageFile, ullAvailPageFile,
                         ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX m);

        [DllImport("kernel32.dll")]
        static extern bool IsProcessorFeaturePresent(int feature);

        const double GB = 1024.0 * 1024 * 1024;

        public static Dictionary<string, object> Read()
        {
            var hw = new Dictionary<string, object>();
            var problems = new List<string>();

            try
            {
                var m = new MEMORYSTATUSEX();
                m.dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX));
                if (GlobalMemoryStatusEx(ref m))
                {
                    hw["ram_gb"] = Math.Round(m.ullTotalPhys / GB, 1);
                    hw["ram_free_gb"] = Math.Round(m.ullAvailPhys / GB, 1);
                }
            }
            catch (Exception e) { problems.Add("memory: " + e.Message); }

            try
            {
                using (var k = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0"))
                    if (k != null) hw["cpu"] = Convert.ToString(k.GetValue("ProcessorNameString") ?? "").Trim();
            }
            catch (Exception e) { problems.Add("processor name: " + e.Message); }
            hw["threads"] = Environment.ProcessorCount;
            try
            {
                int cores = 0;
                using (var s = new ManagementObjectSearcher("SELECT NumberOfCores FROM Win32_Processor"))
                    foreach (ManagementObject o in s.Get())
                        cores += Convert.ToInt32(o["NumberOfCores"]);
                if (cores > 0) hw["cores"] = cores;
            }
            catch (Exception e) { problems.Add("cores: " + e.Message); }
            try
            {
                hw["avx2"] = IsProcessorFeaturePresent(40);   // PF_AVX2_INSTRUCTIONS_AVAILABLE
            }
            catch { }

            var gpus = Gpus.Read(problems);
            hw["gpus"] = gpus;
            hw["vulkan"] = File.Exists(Path.Combine(Environment.SystemDirectory, "vulkan-1.dll"));

            try
            {
                var drive = new DriveInfo(Path.GetPathRoot(Program.Root));
                hw["disk_free_gb"] = Math.Round(drive.AvailableFreeSpace / GB, 1);
                hw["disk"] = drive.Name;
            }
            catch (Exception e) { problems.Add("disk: " + e.Message); }

            // Environment.OSVersion says Windows 8 to programs without a
            // manifest; the registry says what it really is.
            try
            {
                using (var k = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
                {
                    string build = k == null ? "" : Convert.ToString(k.GetValue("CurrentBuild") ?? "");
                    int b;
                    string name = int.TryParse(build, out b) && b >= 22000 ? "Windows 11" : "Windows 10";
                    string ver = k == null ? "" : Convert.ToString(k.GetValue("DisplayVersion") ?? "");
                    hw["os"] = (name + " " + ver + " (build " + build + ")").Replace("  ", " ");
                }
            }
            catch { hw["os"] = Environment.OSVersion.VersionString; }
            hw["x64"] = Environment.Is64BitOperatingSystem;
            hw["arm64"] = string.Equals(Environment.GetEnvironmentVariable("PROCESSOR_ARCHITECTURE"), "ARM64",
                                        StringComparison.OrdinalIgnoreCase) ||
                          string.Equals(Environment.GetEnvironmentVariable("PROCESSOR_ARCHITEW6432"), "ARM64",
                                        StringComparison.OrdinalIgnoreCase);
            if (problems.Count > 0) hw["problems"] = problems;
            return hw;
        }
    }

    // Graphics cards, as DXGI (DirectX) reports them: the only source that
    // gives a card's own memory correctly above 4 GB. WMI's AdapterRAM stops
    // at 4 GB, so an 8 GB card reads as 4. The registry is the fallback.
    static class Gpus
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct DXGI_ADAPTER_DESC1
        {
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description;
            public uint VendorId, DeviceId, SubSysId, Revision;
            public UIntPtr DedicatedVideoMemory, DedicatedSystemMemory, SharedSystemMemory;
            public uint LuidLow;
            public int LuidHigh;
            public uint Flags;
        }

        [ComImport, Guid("29038f61-3839-4626-91fd-086879011a05"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IDXGIAdapter1
        {
            // IDXGIObject
            void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
            // IDXGIAdapter
            void EnumOutputs(); void GetDesc(); void CheckInterfaceSupport();
            // IDXGIAdapter1
            [PreserveSig] int GetDesc1(out DXGI_ADAPTER_DESC1 desc);
        }

        [ComImport, Guid("770aae78-f26f-4dba-a829-253c83d1b387"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IDXGIFactory1
        {
            // IDXGIObject
            void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
            // IDXGIFactory
            void EnumAdapters(); void MakeWindowAssociation(); void GetWindowAssociation();
            void CreateSwapChain(); void CreateSoftwareAdapter();
            // IDXGIFactory1
            [PreserveSig] int EnumAdapters1(uint index, out IDXGIAdapter1 adapter);
            [PreserveSig] bool IsCurrent();
        }

        [DllImport("dxgi.dll")]
        static extern int CreateDXGIFactory1(ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IDXGIFactory1 factory);

        const double GB = 1024.0 * 1024 * 1024;

        static string Vendor(uint id)
        {
            switch (id)
            {
                case 0x10DE: return "NVIDIA";
                case 0x1002: case 0x1022: return "AMD";
                case 0x8086: return "Intel";
                case 0x5143: return "Qualcomm";
                case 0x1414: return "Microsoft";
                default: return "other";
            }
        }

        public static List<object> Read(List<string> problems)
        {
            var list = new List<object>();
            try
            {
                Guid iid = typeof(IDXGIFactory1).GUID;
                IDXGIFactory1 factory;
                if (CreateDXGIFactory1(ref iid, out factory) == 0)
                {
                    for (uint i = 0; i < 16; i++)
                    {
                        IDXGIAdapter1 a;
                        if (factory.EnumAdapters1(i, out a) != 0) break;
                        DXGI_ADAPTER_DESC1 d;
                        if (a.GetDesc1(out d) == 0)
                        {
                            bool software = (d.Flags & 2) != 0 || d.VendorId == 0x1414;
                            if (!software) list.Add(Describe(d.Description, d.VendorId,
                                (double)d.DedicatedVideoMemory.ToUInt64(), (double)d.SharedSystemMemory.ToUInt64(), "dxgi"));
                        }
                        Marshal.ReleaseComObject(a);
                    }
                    Marshal.ReleaseComObject(factory);
                }
            }
            catch (Exception e) { problems.Add("graphics (DirectX): " + e.Message); }
            if (list.Count > 0) return list;

            try
            {
                using (var cls = Registry.LocalMachine.OpenSubKey(
                    @"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}"))
                {
                    if (cls != null)
                        foreach (string sub in cls.GetSubKeyNames())
                        {
                            if (sub.Length != 4) continue;
                            using (var k = cls.OpenSubKey(sub))
                            {
                                if (k == null) continue;
                                string name = Convert.ToString(k.GetValue("DriverDesc") ?? "");
                                if (name.Length == 0 || name.IndexOf("Basic", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                                double bytes = 0;
                                object q = k.GetValue("HardwareInformation.qwMemorySize");
                                if (q is long) bytes = (long)q;
                                else
                                {
                                    object m = k.GetValue("HardwareInformation.MemorySize");
                                    if (m is int) bytes = (uint)(int)m;
                                    else if (m is byte[] && ((byte[])m).Length >= 4) bytes = BitConverter.ToUInt32((byte[])m, 0);
                                }
                                string pnp = Convert.ToString(k.GetValue("MatchingDeviceId") ?? "").ToUpperInvariant();
                                uint vid = 0;
                                int at = pnp.IndexOf("VEN_");
                                if (at >= 0 && pnp.Length >= at + 8)
                                    try { vid = Convert.ToUInt32(pnp.Substring(at + 4, 4), 16); } catch { }
                                list.Add(Describe(name, vid, bytes, 0, "registry"));
                            }
                        }
                }
            }
            catch (Exception e) { problems.Add("graphics (registry): " + e.Message); }
            return list;
        }

        static Dictionary<string, object> Describe(string name, uint vendorId, double dedicated, double shared, string source)
        {
            var g = new Dictionary<string, object>();
            g["name"] = (name ?? "").Trim();
            g["vendor"] = Vendor(vendorId);
            g["vram_gb"] = Math.Round(dedicated / GB, 1);
            g["shared_gb"] = Math.Round(shared / GB, 1);
            // A card with its own memory. Built-in graphics report a small
            // carve-out (128 MB to 2 GB) and use the PC's memory instead.
            g["dedicated"] = dedicated >= 3.0 * GB;
            g["source"] = source;
            return g;
        }
    }

    // ------------------------------------------------------------------
    // The catalog: which engine build and which model versions TizCat offers
    // ------------------------------------------------------------------
    static class Catalog
    {
        static string CachePath { get { return Path.Combine(Program.Root, "catalog.json"); } }

        public static string Url
        {
            get
            {
                string o = Environment.GetEnvironmentVariable("TIZCAT_LOCALAI_CATALOG");
                return string.IsNullOrEmpty(o) ? Program.CatalogUrl : o;
            }
        }

        public static bool UrlAllowed(string url)
        {
            if (string.IsNullOrEmpty(url)) return false;
            if (url.StartsWith(Program.AllowedPrefix, StringComparison.Ordinal)) return true;
            // Tests only: a second allowed place, set in the helper's own
            // environment (Chromium never sets it).
            string extra = Environment.GetEnvironmentVariable("TIZCAT_LOCALAI_ALLOW");
            return !string.IsNullOrEmpty(extra) && url.StartsWith(extra, StringComparison.Ordinal);
        }

        public static Dictionary<string, object> Load(bool refresh, out bool fromCache, out string fetchedAt)
        {
            fromCache = false;
            fetchedAt = "";
            string cached = File.Exists(CachePath) ? File.ReadAllText(CachePath, Encoding.UTF8) : null;
            if (!refresh && cached != null && (DateTime.Now - File.GetLastWriteTime(CachePath)).TotalHours < 6)
            {
                fromCache = true;
                fetchedAt = File.GetLastWriteTime(CachePath).ToString("s");
                return Parse(cached);
            }
            try
            {
                string text = Http.GetString(Url);
                var parsed = Parse(text);
                if (parsed != null)
                {
                    File.WriteAllText(CachePath, text, new UTF8Encoding(false));
                    fetchedAt = DateTime.Now.ToString("s");
                    return parsed;
                }
            }
            catch (Exception e) { Log.Write("catalog download failed: " + e.Message); }
            if (cached == null) return null;
            fromCache = true;
            fetchedAt = File.GetLastWriteTime(CachePath).ToString("s");
            return Parse(cached);
        }

        static Dictionary<string, object> Parse(string text)
        {
            try
            {
                var d = Program.Json.Deserialize<Dictionary<string, object>>(text);
                if (d != null && d.ContainsKey("models")) return d;
            }
            catch (Exception e) { Log.Write("catalog unreadable: " + e.Message); }
            return null;
        }

        // Only what this helper can install: a newer catalog entry that
        // needs a newer TizCat is left out rather than offered and failed.
        public static Dictionary<string, object> Compatible(Dictionary<string, object> cat)
        {
            var copy = new Dictionary<string, object>(cat);
            var models = new List<object>();
            var raw = cat["models"] as System.Collections.ArrayList;
            if (raw != null)
                foreach (var o in raw)
                {
                    var m = o as Dictionary<string, object>;
                    if (m == null) continue;
                    if (Program.Num(m, "min_helper", 1) > Program.HelperVersion) continue;
                    models.Add(m);
                }
            copy["models"] = models;
            return copy;
        }

        public static Dictionary<string, object> FindModel(Dictionary<string, object> cat, string id)
        {
            var raw = cat["models"] as System.Collections.ArrayList;
            if (raw == null) return null;
            foreach (var o in raw)
            {
                var m = o as Dictionary<string, object>;
                if (m != null && Program.Str(m, "id") == id && Program.Num(m, "min_helper", 1) <= Program.HelperVersion)
                    return m;
            }
            return null;
        }

        public static Dictionary<string, object> FindEngine(Dictionary<string, object> cat, string id)
        {
            object e;
            if (!cat.TryGetValue("engines", out e)) return null;
            var raw = e as System.Collections.ArrayList;
            if (raw == null) return null;
            foreach (var o in raw)
            {
                var m = o as Dictionary<string, object>;
                if (m != null && Program.Str(m, "id") == id) return m;
            }
            return null;
        }
    }

    static class Http
    {
        public static HttpWebRequest Request(string url)
        {
            var r = (HttpWebRequest)WebRequest.Create(url);
            r.UserAgent = "TizCat-LocalAI/" + Program.HelperVersion;
            r.AllowAutoRedirect = true;
            r.Timeout = 60000;
            r.ReadWriteTimeout = 60000;
            r.AutomaticDecompression = DecompressionMethods.None;
            return r;
        }

        public static string GetString(string url)
        {
            if (url.StartsWith("file:", StringComparison.OrdinalIgnoreCase))
                return File.ReadAllText(new Uri(url).LocalPath, Encoding.UTF8);
            var r = Request(url);
            r.Headers["Cache-Control"] = "no-cache";
            using (var resp = (HttpWebResponse)r.GetResponse())
            using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                return sr.ReadToEnd();
        }
    }

    // ------------------------------------------------------------------
    // Installing and removing
    // ------------------------------------------------------------------
    static class Installer
    {
        static string ModelsDir { get { return Path.Combine(Program.Root, "models"); } }
        static string EngineDir { get { return Path.Combine(Program.Root, "engine"); } }
        static string StatusDir { get { return Path.Combine(Program.Root, "status"); } }

        static bool SafeId(string id)
        {
            if (string.IsNullOrEmpty(id) || id.Length > 64) return false;
            foreach (char c in id)
                if (!(char.IsLetterOrDigit(c) || c == '.' || c == '-' || c == '_')) return false;
            return id.Trim('.').Length > 0 && id.IndexOf("..", StringComparison.Ordinal) < 0;
        }

        public static List<object> ListInstalled()
        {
            var list = new List<object>();
            if (!Directory.Exists(ModelsDir)) return list;
            foreach (string dir in Directory.GetDirectories(ModelsDir))
            {
                string info = Path.Combine(dir, "installed.json");
                if (!File.Exists(info)) continue;
                try { list.Add(Program.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(info, Encoding.UTF8))); }
                catch { }
            }
            return list;
        }

        public static Dictionary<string, object> EngineState()
        {
            var d = new Dictionary<string, object>();
            foreach (string kind in new[] { "vulkan", "cpu" })
            {
                string info = Path.Combine(EngineDir, kind, "installed.json");
                if (File.Exists(info))
                    try { d[kind] = Program.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(info, Encoding.UTF8)); }
                    catch { }
            }
            return d;
        }

        public static string EngineExe(string kind)
        {
            string exe = Path.Combine(EngineDir, kind, "llama-server.exe");
            return File.Exists(exe) && File.Exists(Path.Combine(EngineDir, kind, "installed.json")) ? exe : null;
        }

        public static Dictionary<string, object> Start(string id)
        {
            if (!SafeId(id)) return Program.Fail("bad model name");
            bool fromCache;
            string fetched;
            var cat = Catalog.Load(false, out fromCache, out fetched);
            if (cat == null) return Program.Fail("TizCat's list of models could not be downloaded.");
            if (Catalog.FindModel(cat, id) == null) return Program.Fail("This model is not in TizCat's list for this version.");

            // Already running for this model? Then just report it.
            var st = ReadStatus(id);
            if (st != null && (Program.Str(st, "state") == "downloading" || Program.Str(st, "state") == "starting") &&
                WorkerAlive(st))
                return Progress(id);

            Directory.CreateDirectory(StatusDir);
            string cancel = Path.Combine(StatusDir, id + ".cancel");
            if (File.Exists(cancel)) File.Delete(cancel);
            var first = new Dictionary<string, object>();
            first["state"] = "starting";
            first["id"] = id;
            WriteStatus(id, first);

            // A separate copy of this program, so the download goes on when
            // Yuzal's panel (and with it this helper) is closed. Started
            // through the shell so it inherits none of Chromium's pipes.
            var psi = new ProcessStartInfo(Assembly.GetExecutingAssembly().Location, "--worker " + id);
            psi.UseShellExecute = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            psi.CreateNoWindow = true;
            var p = Process.Start(psi);
            first["pid"] = p.Id;
            WriteStatus(id, first);
            Log.Write("install " + id + ": worker " + p.Id);
            var d = Program.Ok();
            d["started"] = true;
            return d;
        }

        static bool WorkerAlive(Dictionary<string, object> st)
        {
            long pid = Program.Num(st, "pid", 0);
            if (pid <= 0) return false;
            try { var p = Process.GetProcessById((int)pid); return !p.HasExited; }
            catch { return false; }
        }

        public static Dictionary<string, object> Progress(string id)
        {
            if (!SafeId(id)) return Program.Fail("bad model name");
            var st = ReadStatus(id);
            var d = Program.Ok();
            if (st == null)
            {
                d["state"] = File.Exists(Path.Combine(ModelsDir, id, "installed.json")) ? "done" : "none";
                return d;
            }
            foreach (var kv in st) d[kv.Key] = kv.Value;
            string s = Program.Str(st, "state");
            if ((s == "downloading" || s == "starting" || s == "verifying" || s == "joining") && !WorkerAlive(st))
            {
                // The download stopped (PC asleep, worker ended): pressing
                // Install again carries on where it stopped.
                d["state"] = "paused";
            }
            return d;
        }

        public static Dictionary<string, object> Cancel(string id)
        {
            if (!SafeId(id)) return Program.Fail("bad model name");
            Directory.CreateDirectory(StatusDir);
            File.WriteAllText(Path.Combine(StatusDir, id + ".cancel"), "cancel");
            return Program.Ok();
        }

        public static Dictionary<string, object> Remove(string id)
        {
            if (!SafeId(id)) return Program.Fail("bad model name");
            var running = Server.Status();
            if (running != null && Program.Str(running, "model") == id) Server.Stop();
            Cancel(id);
            Thread.Sleep(300);
            string dir = Path.Combine(ModelsDir, id);
            try
            {
                if (Directory.Exists(dir)) Directory.Delete(dir, true);
                string st = Path.Combine(StatusDir, id + ".json");
                if (File.Exists(st)) File.Delete(st);
            }
            catch (Exception e) { return Program.Fail("Could not remove it yet: " + e.Message); }
            Log.Write("removed " + id);
            return Program.Ok();
        }

        public static Dictionary<string, object> RemoveAll()
        {
            Server.Stop();
            foreach (var o in ListInstalled())
            {
                var m = o as Dictionary<string, object>;
                if (m != null) Cancel(Program.Str(m, "id"));
            }
            Thread.Sleep(500);
            try
            {
                foreach (string sub in new[] { "models", "engine", "status" })
                {
                    string p = Path.Combine(Program.Root, sub);
                    if (Directory.Exists(p)) Directory.Delete(p, true);
                }
            }
            catch (Exception e) { return Program.Fail("Could not remove everything yet: " + e.Message); }
            Log.Write("removed all local AI");
            return Program.Ok();
        }

        static Dictionary<string, object> ReadStatus(string id)
        {
            string p = Path.Combine(StatusDir, id + ".json");
            for (int i = 0; i < 3; i++)
            {
                try
                {
                    if (!File.Exists(p)) return null;
                    return Program.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(p, Encoding.UTF8));
                }
                catch { Thread.Sleep(50); }
            }
            return null;
        }

        static void WriteStatus(string id, Dictionary<string, object> st)
        {
            Directory.CreateDirectory(StatusDir);
            st["updated"] = DateTime.Now.ToString("s");
            string p = Path.Combine(StatusDir, id + ".json");
            string tmp = p + ".tmp";
            for (int i = 0; i < 5; i++)
            {
                try
                {
                    File.WriteAllText(tmp, Program.Json.Serialize(st), new UTF8Encoding(false));
                    if (File.Exists(p)) File.Delete(p);
                    File.Move(tmp, p);
                    return;
                }
                catch { Thread.Sleep(60); }
            }
        }

        // ---------------- the worker ----------------
        class Canceled : Exception { }

        public static int RunWorker(string id)
        {
            if (!SafeId(id)) return 2;
            bool created;
            using (var mutex = new Mutex(true, "TizCatLocalAI-install-" + id, out created))
            {
                if (!created) return 0;     // another worker has it
                var st = new Dictionary<string, object>();
                st["id"] = id;
                st["pid"] = Process.GetCurrentProcess().Id;
                try
                {
                    bool fromCache;
                    string fetched;
                    var cat = Catalog.Load(true, out fromCache, out fetched);
                    if (cat == null) throw new Exception("TizCat's list of models could not be downloaded.");
                    var model = Catalog.FindModel(cat, id);
                    if (model == null) throw new Exception("This model is not in TizCat's list for this version.");

                    // Everything to download, with its size, so the progress
                    // bar covers the whole job.
                    var jobs = new List<Job>();
                    foreach (string kind in new[] { "vulkan", "cpu" })
                    {
                        var eng = Catalog.FindEngine(cat, Program.Str(model, "engine_" + kind));
                        if (eng == null) eng = Catalog.FindEngine(cat, "llama-" + kind);
                        if (eng == null) continue;
                        if (EngineCurrent(kind, eng)) continue;
                        jobs.Add(Job.ForEngine(kind, eng));
                    }
                    var files = model["files"] as System.Collections.ArrayList;
                    string version = Program.Str(model, "version");
                    string mdir = Path.Combine(ModelsDir, id);
                    foreach (var o in files)
                    {
                        var f = o as Dictionary<string, object>;
                        jobs.Add(Job.ForModelFile(mdir, f));
                    }
                    long total = 0, done = 0;
                    foreach (var j in jobs) total += j.Size;
                    foreach (var j in jobs) if (j.AlreadyDone()) done += j.Size;

                    st["state"] = "downloading";
                    st["total_bytes"] = total;
                    st["done_bytes"] = done;
                    WriteStatus(id, st);

                    var progress = new ProgressWriter(id, st, total, done);
                    foreach (var j in jobs)
                    {
                        if (j.AlreadyDone()) continue;
                        st["file"] = j.Label;
                        j.Run(id, progress);
                    }

                    // Installed: what was put where, and the settings the
                    // catalog suggests for it.
                    var info = new Dictionary<string, object>();
                    info["id"] = id;
                    info["name"] = Program.Str(model, "name");
                    info["version"] = version;
                    info["installed_at"] = DateTime.Now.ToString("s");
                    var paths = new Dictionary<string, object>();
                    foreach (var o in files)
                    {
                        var f = o as Dictionary<string, object>;
                        paths[Program.Str(f, "role")] = Path.Combine(mdir, Program.Str(f, "name"));
                    }
                    info["files"] = paths;
                    info["entry"] = model;
                    File.WriteAllText(Path.Combine(mdir, "installed.json"), Program.Json.Serialize(info), new UTF8Encoding(false));

                    st["state"] = "done";
                    st["done_bytes"] = total;
                    st.Remove("file");
                    WriteStatus(id, st);
                    Log.Write("install " + id + " done");
                    return 0;
                }
                catch (Canceled)
                {
                    st["state"] = "canceled";
                    WriteStatus(id, st);
                    Log.Write("install " + id + " canceled");
                    return 0;
                }
                catch (Exception e)
                {
                    st["state"] = "error";
                    st["message"] = e.Message;
                    WriteStatus(id, st);
                    Log.Write("install " + id + " failed: " + e);
                    return 1;
                }
            }
        }

        static bool EngineCurrent(string kind, Dictionary<string, object> eng)
        {
            string info = Path.Combine(EngineDir, kind, "installed.json");
            if (!File.Exists(info) || EngineExe(kind) == null) return false;
            try
            {
                var have = Program.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(info, Encoding.UTF8));
                return Program.Str(have, "build") == Program.Str(eng, "build");
            }
            catch { return false; }
        }

        class ProgressWriter
        {
            readonly string id;
            readonly Dictionary<string, object> st;
            readonly long total;
            long done;
            DateTime lastWrite = DateTime.MinValue;
            DateTime speedAt = DateTime.Now;
            long speedBase;
            double speed;

            public ProgressWriter(string id, Dictionary<string, object> st, long total, long done)
            {
                this.id = id; this.st = st; this.total = total; this.done = done; speedBase = done;
            }

            public void Add(long bytes)
            {
                done += bytes;
                var now = DateTime.Now;
                double secs = (now - speedAt).TotalSeconds;
                if (secs >= 3)
                {
                    double s = (done - speedBase) / secs;
                    speed = speed <= 0 ? s : speed * 0.6 + s * 0.4;
                    speedAt = now;
                    speedBase = done;
                }
                if ((now - lastWrite).TotalMilliseconds >= 700)
                {
                    lastWrite = now;
                    st["done_bytes"] = done;
                    st["speed_bps"] = Math.Round(speed);
                    st["eta_s"] = speed > 0 ? Math.Round((total - done) / speed) : -1;
                    WriteStatus(id, st);
                    if (File.Exists(Path.Combine(StatusDir, id + ".cancel"))) throw new Canceled();
                }
            }

            public void Phase(string state, string label)
            {
                st["state"] = state;
                st["file"] = label;
                WriteStatus(id, st);
                if (File.Exists(Path.Combine(StatusDir, id + ".cancel"))) throw new Canceled();
            }
        }

        // One thing to fetch: an engine zip or a model file, each given as
        // one or more parts (GitHub keeps each release file under 2 GB).
        class Job
        {
            public string Label, FinalPath, Sha256, EngineKind, EngineBuild;
            public long Size;
            public List<Dictionary<string, object>> Parts = new List<Dictionary<string, object>>();

            public static Job ForEngine(string kind, Dictionary<string, object> eng)
            {
                var j = new Job();
                j.Label = "engine (" + kind + ")";
                j.EngineKind = kind;
                j.EngineBuild = Program.Str(eng, "build");
                j.FinalPath = Path.Combine(EngineDir, ".download", kind + ".zip");
                j.Fill(eng);
                return j;
            }

            public static Job ForModelFile(string dir, Dictionary<string, object> f)
            {
                var j = new Job();
                string name = Program.Str(f, "name");
                if (name.Length == 0 || name != Path.GetFileName(name) || name.StartsWith("."))
                    throw new Exception("bad file name in the catalog");
                j.Label = name;
                j.FinalPath = Path.Combine(dir, name);
                j.Fill(f);
                return j;
            }

            void Fill(Dictionary<string, object> d)
            {
                Size = Program.Num(d, "size", 0);
                Sha256 = Program.Str(d, "sha256").ToLowerInvariant();
                var parts = d.ContainsKey("parts") ? d["parts"] as System.Collections.ArrayList : null;
                if (parts != null && parts.Count > 0)
                    foreach (var o in parts) Parts.Add((Dictionary<string, object>)o);
                else
                {
                    var one = new Dictionary<string, object>();
                    one["url"] = Program.Str(d, "url");
                    one["size"] = Size;
                    one["sha256"] = Sha256;
                    Parts.Add(one);
                }
                long sum = 0;
                foreach (var p in Parts)
                {
                    if (!Catalog.UrlAllowed(Program.Str(p, "url")))
                        throw new Exception("The catalog names a file outside TizCat's releases; nothing was downloaded.");
                    if (Program.Str(p, "sha256").Length != 64) throw new Exception("The catalog has no fingerprint for a file.");
                    sum += Program.Num(p, "size", 0);
                }
                if (Sha256.Length != 64 || sum != Size || Size <= 0) throw new Exception("The catalog's sizes do not add up.");
            }

            public bool AlreadyDone()
            {
                if (EngineKind != null) return false;
                string ok = FinalPath + ".ok";
                return File.Exists(FinalPath) && File.Exists(ok) && new FileInfo(FinalPath).Length == Size &&
                       File.ReadAllText(ok).Trim() == Sha256;
            }

            public void Run(string id, ProgressWriter progress)
            {
                string dir = Path.GetDirectoryName(FinalPath);
                Directory.CreateDirectory(dir);
                string work = Path.Combine(dir, ".download");
                Directory.CreateDirectory(work);
                string baseName = Path.GetFileName(FinalPath);

                // 1. Every part, resumed where it stopped, checked on its own.
                var partFiles = new List<string>();
                for (int i = 0; i < Parts.Count; i++)
                {
                    var p = Parts[i];
                    string path = Path.Combine(work, baseName + ".part" + (i + 1).ToString("00"));
                    partFiles.Add(path);
                    long psize = Program.Num(p, "size", 0);
                    string psha = Program.Str(p, "sha256").ToLowerInvariant();
                    if (File.Exists(path + ".ok") && File.Exists(path) && new FileInfo(path).Length == psize)
                    {
                        progress.Add(psize);
                        continue;
                    }
                    Fetch(Program.Str(p, "url"), path, psize, progress);
                    progress.Phase("verifying", Label);
                    string got = Sha256Of(path);
                    if (got != psha)
                    {
                        File.Delete(path);
                        throw new Exception("A downloaded part of " + Label + " did not match its fingerprint and was deleted. Press Install again to retry.");
                    }
                    File.WriteAllText(path + ".ok", got);
                    progress.Phase("downloading", Label);
                }

                // 2. The parts joined into the real file, and the whole file
                // checked against the fingerprint of the original.
                progress.Phase(Parts.Count > 1 ? "joining" : "verifying", Label);
                string joined = FinalPath + ".joining";
                using (var sha = SHA256.Create())
                {
                    using (var outFs = new FileStream(joined, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20))
                    {
                        var buf = new byte[4 << 20];
                        foreach (string pf in partFiles)
                            using (var inFs = new FileStream(pf, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20))
                            {
                                int n;
                                while ((n = inFs.Read(buf, 0, buf.Length)) > 0)
                                {
                                    sha.TransformBlock(buf, 0, n, null, 0);
                                    outFs.Write(buf, 0, n);
                                }
                            }
                    }
                    sha.TransformFinalBlock(new byte[0], 0, 0);
                    string whole = Hex(sha.Hash);
                    if (whole != Sha256)
                    {
                        File.Delete(joined);
                        foreach (string pf in partFiles) { TryDelete(pf); TryDelete(pf + ".ok"); }
                        throw new Exception(Label + " did not match its fingerprint after joining, so it was deleted. Press Install again to retry.");
                    }
                }
                if (File.Exists(FinalPath)) File.Delete(FinalPath);
                File.Move(joined, FinalPath);
                foreach (string pf in partFiles) { TryDelete(pf); TryDelete(pf + ".ok"); }
                TryDeleteDir(work);

                if (EngineKind != null) InstallEngine();
                else File.WriteAllText(FinalPath + ".ok", Sha256);
                progress.Phase("downloading", Label);
            }

            void InstallEngine()
            {
                string target = Path.Combine(EngineDir, EngineKind);
                string fresh = target + ".new";
                if (Directory.Exists(fresh)) Directory.Delete(fresh, true);
                ZipFile.ExtractToDirectory(FinalPath, fresh);
                // Some builds put everything in one folder inside the zip.
                if (!File.Exists(Path.Combine(fresh, "llama-server.exe")))
                {
                    var found = Directory.GetFiles(fresh, "llama-server.exe", SearchOption.AllDirectories);
                    if (found.Length == 0) throw new Exception("The engine download has no llama-server.exe.");
                    string inner = Path.GetDirectoryName(found[0]);
                    string moved = fresh + ".inner";
                    Directory.Move(inner, moved);
                    Directory.Delete(fresh, true);
                    Directory.Move(moved, fresh);
                }
                Server.StopIfUsing(target);
                if (Directory.Exists(target)) Directory.Delete(target, true);
                Directory.Move(fresh, target);
                var info = new Dictionary<string, object>();
                info["kind"] = EngineKind;
                info["build"] = EngineBuild;
                info["sha256"] = Sha256;
                info["installed_at"] = DateTime.Now.ToString("s");
                File.WriteAllText(Path.Combine(target, "installed.json"), Program.Json.Serialize(info), new UTF8Encoding(false));
                TryDelete(FinalPath);
                TryDeleteDir(Path.GetDirectoryName(FinalPath));
            }

            static void Fetch(string url, string path, long size, ProgressWriter progress)
            {
                long have = File.Exists(path) ? new FileInfo(path).Length : 0;
                if (have > size) { File.Delete(path); have = 0; }
                if (have > 0) progress.Add(have);
                int tries = 0;
                var buf = new byte[1 << 20];
                while (have < size)
                {
                    try
                    {
                        if (url.StartsWith("file:", StringComparison.OrdinalIgnoreCase))
                        {
                            using (var src = File.OpenRead(new Uri(url).LocalPath))
                            using (var dst = new FileStream(path, FileMode.Append, FileAccess.Write))
                            {
                                src.Seek(have, SeekOrigin.Begin);
                                int n;
                                while ((n = src.Read(buf, 0, buf.Length)) > 0)
                                {
                                    dst.Write(buf, 0, n); have += n; progress.Add(n);
                                }
                            }
                            break;
                        }
                        var req = Http.Request(url);
                        if (have > 0) req.AddRange(have);
                        using (var resp = (HttpWebResponse)req.GetResponse())
                        {
                            if (have > 0 && resp.StatusCode != HttpStatusCode.PartialContent)
                            {
                                // The server sent the whole file again: start over.
                                File.Delete(path);
                                progress.Add(-have);
                                have = 0;
                            }
                            using (var s = resp.GetResponseStream())
                            using (var dst = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.Read, 1 << 20))
                            {
                                int n;
                                while ((n = s.Read(buf, 0, buf.Length)) > 0)
                                {
                                    dst.Write(buf, 0, n);
                                    have += n;
                                    progress.Add(n);
                                    if (have > size) throw new Exception("The server sent more than expected.");
                                }
                            }
                        }
                        tries = 0;
                    }
                    catch (Canceled) { throw; }
                    catch (Exception e)
                    {
                        tries++;
                        Log.Write("download " + Path.GetFileName(path) + " try " + tries + ": " + e.Message);
                        if (tries >= 12) throw new Exception("The download keeps failing (" + e.Message + "). Press Install again to carry on.");
                        Thread.Sleep(Math.Min(30000, 2000 * tries));
                        long now = File.Exists(path) ? new FileInfo(path).Length : 0;
                        progress.Add(now - have);
                        have = now;
                    }
                }
            }
        }

        static string Sha256Of(string path)
        {
            using (var sha = SHA256.Create())
            using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20))
                return Hex(sha.ComputeHash(fs));
        }

        static string Hex(byte[] b)
        {
            var sb = new StringBuilder(b.Length * 2);
            foreach (byte x in b) sb.Append(x.ToString("x2"));
            return sb.ToString();
        }

        static void TryDelete(string p) { try { if (File.Exists(p)) File.Delete(p); } catch { } }
        static void TryDeleteDir(string p) { try { if (Directory.Exists(p) && Directory.GetFileSystemEntries(p).Length == 0) Directory.Delete(p); } catch { } }
    }

    // ------------------------------------------------------------------
    // The engine: llama.cpp's llama-server, one model at a time
    // ------------------------------------------------------------------
    static class Server
    {
        static string StatePath { get { return Path.Combine(Program.Root, "server.json"); } }

        static Dictionary<string, object> ReadState()
        {
            try
            {
                if (!File.Exists(StatePath)) return null;
                return Program.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(StatePath, Encoding.UTF8));
            }
            catch { return null; }
        }

        static Process Alive(Dictionary<string, object> st)
        {
            if (st == null) return null;
            long pid = Program.Num(st, "pid", 0);
            if (pid <= 0) return null;
            try
            {
                var p = Process.GetProcessById((int)pid);
                if (p.HasExited) return null;
                if (!p.ProcessName.Equals("llama-server", StringComparison.OrdinalIgnoreCase)) return null;
                return p;
            }
            catch { return null; }
        }

        public static Dictionary<string, object> Status()
        {
            var st = ReadState();
            if (Alive(st) == null) return null;
            return st;
        }

        public static void Stop()
        {
            var st = ReadState();
            var p = Alive(st);
            if (p != null)
            {
                try { p.Kill(); p.WaitForExit(5000); } catch { }
                Log.Write("engine stopped (" + Program.Str(st, "model") + ")");
            }
            try { if (File.Exists(StatePath)) File.Delete(StatePath); } catch { }
            try { string k = Path.Combine(Program.Root, "engine.key"); if (File.Exists(k)) File.Delete(k); } catch { }
        }

        public static void StopIfUsing(string engineDir)
        {
            var st = ReadState();
            if (st != null && Program.Str(st, "exe").StartsWith(engineDir, StringComparison.OrdinalIgnoreCase)) Stop();
        }

        static int FreePort()
        {
            var l = new TcpListener(IPAddress.Loopback, 0);
            l.Start();
            int port = ((IPEndPoint)l.LocalEndpoint).Port;
            l.Stop();
            return port;
        }

        static string NewKey()
        {
            var b = new byte[24];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(b);
            return Convert.ToBase64String(b).Replace('+', '-').Replace('/', '_').TrimEnd('=');
        }

        static string Quote(string s) { return "\"" + s.Replace("\"", "") + "\""; }

        // start {id, ctx, threads, gpu: "auto"|"off"}. Waits until the model
        // is loaded (or the engine gave up), so Yuzal can chat straight away.
        public static Dictionary<string, object> Start(Dictionary<string, object> req)
        {
            string id = Program.Str(req, "id");
            Dictionary<string, object> info = null;
            foreach (var o in Installer.ListInstalled())
            {
                var m = o as Dictionary<string, object>;
                if (m != null && Program.Str(m, "id") == id) info = m;
            }
            if (info == null) return Program.Fail("This model is not installed.");
            var files = info["files"] as Dictionary<string, object>;
            string model = Program.Str(files, "model");
            string mmproj = Program.Str(files, "mmproj");
            if (!File.Exists(model)) return Program.Fail("The model file is missing. Remove the model and install it again.");

            long ctx = Math.Max(2048, Math.Min(262144, Program.Num(req, "ctx", 8192)));
            long threads = Program.Num(req, "threads", 0);
            string gpu = Program.Str(req, "gpu");
            bool vision = Program.Num(req, "vision", 1) != 0 && mmproj.Length > 0 && File.Exists(mmproj);

            // Same model and settings already running: hand it back.
            var cur = Status();
            if (cur != null && Program.Str(cur, "model") == id && Program.Num(cur, "ctx", 0) == ctx &&
                Program.Str(cur, "gpu_wanted") == gpu && Program.Num(cur, "threads", 0) == threads &&
                (Program.Num(cur, "vision", 0) != 0) == vision)
            {
                var same = Program.Ok();
                foreach (var kv in cur) same[kv.Key] = kv.Value;
                return same;
            }
            Stop();

            var kinds = new List<string>();
            if (gpu != "off" && Installer.EngineExe("vulkan") != null) kinds.Add("vulkan");
            if (Installer.EngineExe("cpu") != null) kinds.Add("cpu");
            if (kinds.Count == 0) return Program.Fail("The AI engine is not installed. Install a model again to get it.");

            string lastError = "";
            foreach (string kind in kinds)
            {
                string exe = Installer.EngineExe(kind);
                int port = FreePort();
                string key = NewKey();
                string logDir = Path.Combine(Program.Root, "logs");
                Directory.CreateDirectory(logDir);
                string log = Path.Combine(logDir, "engine.log");
                try { if (File.Exists(log)) { File.Copy(log, log + ".old", true); File.Delete(log); } } catch { }
                string keyFile = Path.Combine(Program.Root, "engine.key");
                File.WriteAllText(keyFile, key);

                var args = new StringBuilder();
                args.Append("-m ").Append(Quote(model));
                if (vision) args.Append(" --mmproj ").Append(Quote(mmproj));
                else args.Append(" --no-mmproj");
                args.Append(" --host 127.0.0.1 --port ").Append(port);
                args.Append(" --api-key-file ").Append(Quote(keyFile));
                args.Append(" -c ").Append(ctx).Append(" -np 1 --no-webui --jinja");
                args.Append(" --alias ").Append(Quote(id));
                if (threads > 0) args.Append(" -t ").Append(threads);
                if (kind == "cpu") args.Append(" -ngl 0");
                args.Append(" --log-file ").Append(Quote(log));
                // Hand the memory back after half an hour of no questions.
                args.Append(" --sleep-idle-seconds 1800");
                // When Yuzal caps the thinking (Effort), the model is told why
                // its thinking stopped, so it goes straight to the answer.
                args.Append(" --reasoning-budget-message ").Append(Quote(" Time is up, so I will answer now."));

                var psi = new ProcessStartInfo(exe, args.ToString());
                psi.UseShellExecute = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                psi.CreateNoWindow = true;
                psi.WorkingDirectory = Path.GetDirectoryName(exe);
                Process p;
                try { p = Process.Start(psi); }
                catch (Exception e) { lastError = e.Message; continue; }
                Log.Write("engine " + kind + " pid " + p.Id + ": " + args.ToString().Replace(key, "***"));

                var st = new Dictionary<string, object>();
                st["pid"] = p.Id;
                st["port"] = port;
                st["key"] = key;
                st["model"] = id;
                st["name"] = Program.Str(info, "name");
                st["engine"] = kind;
                st["exe"] = exe;
                st["ctx"] = ctx;
                st["threads"] = threads;
                st["gpu_wanted"] = gpu;
                st["vision"] = vision ? 1 : 0;
                st["started"] = DateTime.Now.ToString("s");
                File.WriteAllText(StatePath, Program.Json.Serialize(st), new UTF8Encoding(false));
                // The engine reads the key file once it starts; it is removed when the engine stops.

                // Wait for "loaded". A big model from a slow disk can take a
                // minute; a broken graphics driver usually fails in seconds.
                var t0 = DateTime.Now;
                bool up = false;
                while ((DateTime.Now - t0).TotalSeconds < 300)
                {
                    if (p.HasExited) break;
                    if (Healthy(port)) { up = true; break; }
                    Thread.Sleep(500);
                }
                if (up)
                {
                    st["load_seconds"] = Math.Round((DateTime.Now - t0).TotalSeconds, 1);
                    st["offload"] = OffloadSummary(log);
                    File.WriteAllText(StatePath, Program.Json.Serialize(st), new UTF8Encoding(false));
                    var d = Program.Ok();
                    foreach (var kv in st) d[kv.Key] = kv.Value;
                    return d;
                }
                lastError = p.HasExited ? "the engine stopped while loading" : "the engine took too long to load";
                Log.Write("engine " + kind + " failed: " + lastError + "\n" + Log.Tail(log, 1500));
                try { if (!p.HasExited) p.Kill(); } catch { }
                try { File.Delete(StatePath); } catch { }
            }
            var f = Program.Fail("The model could not be started: " + lastError + ".");
            f["log"] = Log.Tail(Path.Combine(Program.Root, "logs", "engine.log"), 3000);
            return f;
        }

        static bool Healthy(int port)
        {
            try
            {
                var r = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/health");
                r.Timeout = 1500;
                r.Proxy = null;
                using (var resp = (HttpWebResponse)r.GetResponse()) return resp.StatusCode == HttpStatusCode.OK;
            }
            catch { return false; }
        }

        // From the engine's log: how much of the model went to the graphics
        // card, in its own words ("offloaded 33/33 layers to GPU").
        static string OffloadSummary(string log)
        {
            string text = Log.Tail(log, 200000);
            int at = text.LastIndexOf("offloaded ", StringComparison.Ordinal);
            if (at < 0) return "";
            int end = text.IndexOf('\n', at);
            return (end > at ? text.Substring(at, end - at) : text.Substring(at)).Trim();
        }
    }

    // Text from a screenshot, read by Windows' own text recognition
    // (Windows.Media.Ocr): built into Windows 10 and 11, offline, about a
    // quarter of a second for a screen, with any model, including one that
    // cannot see pictures. The Windows types are looked up while running, so
    // the helper still compiles with the plain .NET Framework compiler and
    // needs no Windows SDK.
    static class Ocr
    {
        const string Rt = ", System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089";
        const int MaxChars = 20000;
        static MethodInfo asTask;

        static Type WinRt(string name)
        {
            return Type.GetType(name + ", Windows.Foundation, ContentType=WindowsRuntime", true);
        }

        static object Await(object operation, Type result)
        {
            var task = (System.Threading.Tasks.Task)asTask.MakeGenericMethod(result).Invoke(null, new[] { operation });
            if (!task.Wait(20000)) throw new TimeoutException("it took longer than 20 seconds");
            return task.GetType().GetProperty("Result").GetValue(task, null);
        }

        static object Get(object o, string property)
        {
            return o.GetType().GetProperty(property).GetValue(o, null);
        }

        public static Dictionary<string, object> Read(string image)
        {
            if (string.IsNullOrEmpty(image)) return Program.Fail("No picture was given to read.");
            int comma = image.IndexOf(',');
            if (image.StartsWith("data:", StringComparison.Ordinal) && comma > 0) image = image.Substring(comma + 1);
            byte[] bytes;
            try { bytes = Convert.FromBase64String(image); }
            catch { return Program.Fail("The picture could not be read (not base64)."); }

            var watch = Stopwatch.StartNew();
            try
            {
                if (asTask == null)
                {
                    Type ext = Type.GetType("System.WindowsRuntimeSystemExtensions" + Rt, true);
                    foreach (var m in ext.GetMethods())
                    {
                        if (m.Name == "AsTask" && m.IsGenericMethodDefinition && m.GetParameters().Length == 1
                            && m.GetParameters()[0].ParameterType.Name == "IAsyncOperation`1") { asTask = m; break; }
                    }
                    if (asTask == null) throw new MissingMethodException("AsTask");
                }
                Type streams = Type.GetType("System.IO.WindowsRuntimeStreamExtensions" + Rt, true);
                Type tDecoder = WinRt("Windows.Graphics.Imaging.BitmapDecoder");
                Type tBitmap = WinRt("Windows.Graphics.Imaging.SoftwareBitmap");
                Type tEngine = WinRt("Windows.Media.Ocr.OcrEngine");
                Type tResult = WinRt("Windows.Media.Ocr.OcrResult");

                object engine = tEngine.GetMethod("TryCreateFromUserProfileLanguages").Invoke(null, null);
                if (engine == null)
                    return Program.Fail("Windows has no text recognition for this PC's languages. It comes with a language's "
                        + "optional features in Settings, Time & language, Language & region.");

                object stream = streams.GetMethod("AsRandomAccessStream").Invoke(null, new object[] { new MemoryStream(bytes) });
                MethodInfo create = null;
                foreach (var m in tDecoder.GetMethods())
                    if (m.Name == "CreateAsync" && m.GetParameters().Length == 1) { create = m; break; }
                object decoder = Await(create.Invoke(null, new[] { stream }), tDecoder);
                object bitmap = Await(tDecoder.GetMethod("GetSoftwareBitmapAsync", Type.EmptyTypes).Invoke(decoder, null), tBitmap);
                long width = Convert.ToInt64(Get(bitmap, "PixelWidth")), height = Convert.ToInt64(Get(bitmap, "PixelHeight"));
                long most = Convert.ToInt64(tEngine.GetProperty("MaxImageDimension").GetValue(null, null));
                if (width > most || height > most)
                    return Program.Fail("The picture is too large for Windows text recognition (" + width + " x " + height + ").");

                object result = Await(tEngine.GetMethod("RecognizeAsync").Invoke(engine, new[] { bitmap }), tResult);
                var text = new StringBuilder();
                int lines = 0;
                foreach (var line in (System.Collections.IEnumerable)Get(result, "Lines"))
                {
                    string t = Convert.ToString(Get(line, "Text"));
                    if (string.IsNullOrEmpty(t)) continue;
                    if (text.Length + t.Length + 1 > MaxChars) break;
                    text.Append(t).Append('\n');
                    lines++;
                }
                var d = Program.Ok();
                d["text"] = text.ToString().TrimEnd();
                d["lines"] = lines;
                d["lang"] = Convert.ToString(Get(Get(engine, "RecognizerLanguage"), "LanguageTag"));
                d["width"] = width;
                d["height"] = height;
                d["ms"] = watch.ElapsedMilliseconds;
                return d;
            }
            catch (Exception e)
            {
                Exception inner = e;
                while (inner.InnerException != null) inner = inner.InnerException;
                Log.Write("ocr failed: " + e);
                return Program.Fail("Windows text recognition failed: " + inner.Message);
            }
        }
    }
}
