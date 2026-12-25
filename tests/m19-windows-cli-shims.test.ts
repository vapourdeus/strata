import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { platformCommand, resolveWindowsCommand, run } from '../server/util';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'strata shims '));

describe('Windows CLI shims (codex and gemini installed with npm)', () => {
  it('leaves commands alone off Windows', () => {
    expect(platformCommand('codex', ['exec', '-'], {}, 'linux')).toEqual({ cmd: 'codex', args: ['exec', '-'], verbatim: false });
  });

  it('finds a shim on PATH in PATHEXT order and leaves native executables alone', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'codex.cmd'), '');
    fs.writeFileSync(path.join(dir, 'claude.exe'), '');
    const env = { Path: dir, PATHEXT: '.exe;.cmd' };
    expect(resolveWindowsCommand('codex', env)).toBe(path.join(dir, 'codex.cmd'));
    expect(platformCommand('claude', ['--version'], env, 'win32')).toEqual({ cmd: 'claude', args: ['--version'], verbatim: false });
    expect(platformCommand('missing', [], env, 'win32').cmd).toBe('missing');
  });

  it('routes a shim through cmd.exe with every argument quoted and escaped', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'codex.cmd'), '');
    const launch = platformCommand('codex', ['-m', 'gpt & calc', '-C', 'C:\\My Projects\\app'], { PATH: dir, PATHEXT: '.cmd', ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, 'win32');
    expect(launch.cmd).toBe('C:\\Windows\\system32\\cmd.exe');
    expect(launch.verbatim).toBe(true);
    expect(launch.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(launch.args[3]).toContain('^^^&');
    expect(launch.args[3]).not.toMatch(/[^^]&/);
  });

  it.runIf(process.platform === 'win32')('passes arguments and stdin through a real npm-style shim unchanged', async () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.writeFileSync(
      path.join(dir, 'lib', 'echo.js'),
      'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify({args:process.argv.slice(2),stdin:s})))'
    );
    fs.writeFileSync(path.join(dir, 'echoargs.cmd'), '@ECHO off\r\nSETLOCAL\r\nnode "%~dp0\\lib\\echo.js" %*\r\n');
    const args = ['exec', '-C', 'C:\\My Projects (1)\\app', '-m', 'gpt & echo PWNED', '-c', 'a="b c"', '100%', '%PATH%', '!x!', 'a^b', 'trail\\', '-'];
    const res = await run('echoargs', args, { env: { ...process.env, PATH: `${dir};${process.env.PATH}` }, input: 'prompt & "quoted" %PATH%' });
    expect(res.code).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ args, stdin: 'prompt & "quoted" %PATH%' });
  });
});
