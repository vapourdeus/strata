/* Lightweight zero-dependency PTY launcher for interactive CLI auth flows (e.g. `claude setup-token`). */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WIN_CONPTY_PS1 = `param([string]$CmdLine)
$src = @"
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public class StrataConPty {
  [StructLayout(LayoutKind.Sequential)] struct COORD { public short X, Y; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO {
    public int cb; public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out IntPtr hRead, out IntPtr hWrite, IntPtr lpAttrs, int nSize);
  [DllImport("kernel32.dll", SetLastError = true)] static extern int CreatePseudoConsole(COORD size, IntPtr hInput, IntPtr hOutput, uint dwFlags, out IntPtr phPC);
  [DllImport("kernel32.dll", SetLastError = true)] static extern void ClosePseudoConsole(IntPtr hPC);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr lpAttrList, int dwAttrCount, int dwFlags, ref IntPtr lpSize);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr lpAttrList, uint dwFlags, IntPtr attr, IntPtr lpValue, IntPtr cbSize, IntPtr lpPrev, IntPtr lpRet);
  [DllImport("kernel32.dll", SetLastError = true)] static extern void DeleteProcThreadAttributeList(IntPtr lpAttrList);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessW(string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr h, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);

  public static int Run(string cmdLine) {
    IntPtr inR, inW, outR, outW, hPC;
    if (!CreatePipe(out inR, out inW, IntPtr.Zero, 0)) return 101;
    if (!CreatePipe(out outR, out outW, IntPtr.Zero, 0)) return 102;
    var size = new COORD { X = 500, Y = 40 };
    int hr = CreatePseudoConsole(size, inR, outW, 0, out hPC);
    if (hr != 0) return 103;

    IntPtr attrSize = IntPtr.Zero;
    InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attrSize);
    IntPtr attrList = Marshal.AllocHGlobal(attrSize);
    InitializeProcThreadAttributeList(attrList, 1, 0, ref attrSize);
    if (!UpdateProcThreadAttribute(attrList, 0, (IntPtr)0x00020016, hPC, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero)) return 104;

    var si = new STARTUPINFOEX();
    si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
    si.StartupInfo.dwFlags = 0x00000100;
    si.lpAttributeList = attrList;

    PROCESS_INFORMATION pi;
    bool ok = CreateProcessW(null, cmdLine, IntPtr.Zero, IntPtr.Zero, false, 0x00080000, IntPtr.Zero, null, ref si, out pi);
    CloseHandle(inR);
    CloseHandle(outW);
    if (!ok) {
      ClosePseudoConsole(hPC);
      CloseHandle(inW); CloseHandle(outR);
      DeleteProcThreadAttributeList(attrList); Marshal.FreeHGlobal(attrList);
      return 105;
    }

    var ptyOut = new FileStream(new SafeFileHandle(outR, true), FileAccess.Read);
    var ptyIn = new FileStream(new SafeFileHandle(inW, true), FileAccess.Write);
    var stdOut = Console.OpenStandardOutput();
    var stdIn = Console.OpenStandardInput();

    var outThread = new Thread(() => {
      byte[] buf = new byte[4096];
      try {
        int n;
        while ((n = ptyOut.Read(buf, 0, buf.Length)) > 0) {
          stdOut.Write(buf, 0, n);
          stdOut.Flush();
        }
      } catch {}
    });
    outThread.IsBackground = true;
    outThread.Start();

    var inThread = new Thread(() => {
      byte[] buf = new byte[1024];
      try {
        int n;
        while ((n = stdIn.Read(buf, 0, buf.Length)) > 0) {
          ptyIn.Write(buf, 0, n);
          ptyIn.Flush();
        }
        // Parent closed stdin -> terminate child cleanly so no orphan process remains.
        TerminateProcess(pi.hProcess, 0);
      } catch {}
    });
    inThread.IsBackground = true;
    inThread.Start();

    WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
    uint code = 0;
    GetExitCodeProcess(pi.hProcess, out code);
    ClosePseudoConsole(hPC);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
    DeleteProcThreadAttributeList(attrList);
    Marshal.FreeHGlobal(attrList);
    try { outThread.Join(500); } catch {}
    return (int)code;
  }
}
"@
Add-Type -TypeDefinition $src -Language CSharp
$ec = [StrataConPty]::Run($CmdLine)
exit $ec
`;

const POSIX_PTY_PY = `import os, pty, select, sys, struct, fcntl, termios
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
try:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 500, 0, 0))
except Exception:
    pass
while True:
    r, _, _ = select.select([fd, 0], [], [], 0.2)
    if fd in r:
        try:
            data = os.read(fd, 4096)
            if not data:
                break
            os.write(1, data)
        except OSError:
            break
    if 0 in r:
        data = os.read(0, 1024)
        if not data:
            break
        os.write(fd, data)
`;

const POSIX_INTERACTIVE_PTY_PY = `import os, pty, select, signal, struct, sys, fcntl, termios, re

master_fd, slave_fd = pty.openpty()
pid = os.fork()
if pid == 0:
    os.close(master_fd)
    os.setsid()
    try:
        fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
    except Exception:
        pass
    os.dup2(slave_fd, 0)
    os.dup2(slave_fd, 1)
    os.dup2(slave_fd, 2)
    if slave_fd > 2:
        os.close(slave_fd)
    os.execvp(sys.argv[1], sys.argv[1:])

os.close(slave_fd)

def set_size(cols, rows):
    try:
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        os.kill(pid, signal.SIGWINCH)
    except Exception:
        pass

def handle_term(signum, frame):
    try:
        os.killpg(pid, signal.SIGTERM)
    except Exception:
        pass
    raise SystemExit(0)

signal.signal(signal.SIGTERM, handle_term)
set_size(80, 24)

RESIZE_RE = re.compile(rb"\\x1b\\]9999;resize;(\\d+);(\\d+)\\x07")
pending = b""

def write_all(fd, data):
    mv = memoryview(data)
    while mv:
        n = os.write(fd, mv)
        mv = mv[n:]

try:
    while True:
        r, _, _ = select.select([master_fd, 0], [], [], 0.2)
        if master_fd in r:
            try:
                data = os.read(master_fd, 4096)
                if not data:
                    break
                write_all(1, data)
            except OSError:
                break
        if 0 in r:
            data = os.read(0, 4096)
            if not data:
                break
            buf = pending + data
            pending = b""
            pos = 0
            for m in RESIZE_RE.finditer(buf):
                if m.start() > pos:
                    write_all(master_fd, buf[pos:m.start()])
                set_size(int(m.group(1)), int(m.group(2)))
                pos = m.end()
            tail = buf[pos:]
            idx = tail.rfind(b"\\x1b]9999;")
            if idx != -1 and b"\\x07" not in tail[idx:]:
                if idx > 0:
                    write_all(master_fd, tail[:idx])
                pending = tail[idx:]
            elif tail:
                write_all(master_fd, tail)
        try:
            wpid, status = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                sys.exit(os.waitstatus_to_exitcode(status))
        except ChildProcessError:
            break
finally:
    try:
        os.close(master_fd)
    except Exception:
        pass
    try:
        os.killpg(pid, signal.SIGTERM)
    except Exception:
        pass
    try:
        _, status = os.waitpid(pid, 0)
        sys.exit(os.waitstatus_to_exitcode(status))
    except Exception:
        pass
`;

export const PTY_RESIZE_MIN_COLS = 10;
export const PTY_RESIZE_MAX_COLS = 500;
export const PTY_RESIZE_MIN_ROWS = 4;
export const PTY_RESIZE_MAX_ROWS = 200;

export function clampPtySize(cols: number, rows: number): { cols: number; rows: number } {
  const c = Math.max(PTY_RESIZE_MIN_COLS, Math.min(PTY_RESIZE_MAX_COLS, Math.floor(Number.isFinite(cols) ? cols : 80)));
  const r = Math.max(PTY_RESIZE_MIN_ROWS, Math.min(PTY_RESIZE_MAX_ROWS, Math.floor(Number.isFinite(rows) ? rows : 24)));
  return { cols: c, rows: r };
}

export function encodePtyResize(cols: number, rows: number): string {
  const { cols: c, rows: r } = clampPtySize(cols, rows);
  return `\x1b]9999;resize;${c};${r}\x07`;
}

export function parsePtyResizeControl(input: string): { text: string; resizes: { cols: number; rows: number }[] } {
  const resizes: { cols: number; rows: number }[] = [];
  const text = input.replace(/\x1b\]9999;resize;(\d+);(\d+)\x07/g, (_, c, r) => {
    resizes.push(clampPtySize(Number(c), Number(r)));
    return '';
  });
  return { text, resizes };
}

function ensureWinHelperScript(): string {
  const file = path.join(os.tmpdir(), 'strata-conpty-v1.ps1');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== WIN_CONPTY_PS1) {
    fs.writeFileSync(file, WIN_CONPTY_PS1, 'utf8');
  }
  return file;
}

function resolveWindowsExe(bin: string): string {
  const pathEnv = process.env.PATH || '';
  const exts = ['.exe', '.cmd', '.bat', ''];
  for (const dir of pathEnv.split(';').filter(Boolean)) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${bin}${ext}`);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
  }
  return bin;
}

/** Spawn an interactive CLI command inside a real 500-col pseudo-terminal (Windows ConPTY or POSIX pty). */
export function spawnInPty(bin: string, args: string[], env: NodeJS.ProcessEnv = process.env): ChildProcess {
  if (process.platform === 'win32') {
    const script = ensureWinHelperScript();
    const resolved = resolveWindowsExe(bin);
    const quote = (s: string) => (/\s/.test(s) ? `"${s}"` : s);
    const cmdLine = [quote(resolved), ...args.map(quote)].join(' ');
    return spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-CmdLine', cmdLine], {
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }
  return spawn('python3', ['-u', '-c', POSIX_PTY_PY, bin, ...args], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/** Spawn an interactive resizable shell PTY with cwd support (POSIX python3 pty.openpty + TIOCSWINSZ, Windows ConPTY fallback). */
export function spawnInteractivePty(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env
): ChildProcess {
  if (process.platform === 'win32') {
    const script = ensureWinHelperScript();
    const resolved = resolveWindowsExe(bin);
    const quote = (s: string) => (/\s/.test(s) ? `"${s}"` : s);
    const cmdLine = [quote(resolved), ...args.map(quote)].join(' ');
    return spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-CmdLine', cmdLine], {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }
  return spawn('python3', ['-u', '-c', POSIX_INTERACTIVE_PTY_PY, bin, ...args], {
    cwd,
    env,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}
