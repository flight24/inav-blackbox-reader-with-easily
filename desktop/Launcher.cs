using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

internal static class Launcher {
    [STAThread]
    static void Main(string[] args) {
        try {
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "INAVBlackboxReader", "portable-__BUILD_ID__");
            using (var mutex = new Mutex(false, "Local\\INAVBlackboxReaderExtract__BUILD_ID__")) {
                mutex.WaitOne();
                try {
                    string marker = Path.Combine(root, ".complete");
                    if (!File.Exists(marker)) {
                        Directory.CreateDirectory(root);
                        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                        using (var zip = new ZipArchive(stream, ZipArchiveMode.Read)) {
                            foreach (var entry in zip.Entries) {
                                string target = Path.GetFullPath(Path.Combine(root, entry.FullName));
                                if (!target.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new IOException("Invalid archive path");
                                if (entry.Name.Length == 0) { Directory.CreateDirectory(target); continue; }
                                Directory.CreateDirectory(Path.GetDirectoryName(target));
                                using (var input = entry.Open())
                                using (var output = File.Create(target)) input.CopyTo(output);
                            }
                        }
                        File.WriteAllText(marker, "ready");
                    }
                } finally { mutex.ReleaseMutex(); }
            }
            Process.Start(new ProcessStartInfo(Path.Combine(root, "INAVBlackboxReader.exe")) { WorkingDirectory = root, UseShellExecute = false });
        } catch (Exception error) {
            MessageBox.Show("Unable to start INAV Blackbox Reader:\n" + error.Message, "INAV Blackbox Reader", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
