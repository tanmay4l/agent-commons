"""Native policy tests use disposable paths. Cross-platform tests check arguments without running them.
REQUIRE_NATIVE_SANDBOX=1 turns "not run here" into a failure, so a required run cannot pass by skipping."""
import base64
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import commons as client


def unavailable():
    """Why this machine cannot start the native sandbox, or None when it can."""
    probe = (['/usr/bin/bwrap', '--unshare-all', '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64', '--', '/usr/bin/true']
             if sys.platform == 'linux' else ['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', '/usr/bin/true'])
    try: done = subprocess.run(probe, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30)
    except (OSError, subprocess.TimeoutExpired) as e: return str(e)
    return None if done.returncode == 0 else done.stdout.decode(errors='replace').strip() or 'exit %d' % done.returncode


class Sandbox(unittest.TestCase):
    def native(self):
        why = unavailable()
        if why and os.environ.get('REQUIRE_NATIVE_SANDBOX'): self.fail('native sandbox required here but unavailable. ' + why)
        if why: self.skipTest('not run here, native sandbox unavailable. ' + why)

    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name).resolve()
        self.job, self.temp, self.key = root/'job', root/'tmp', root/'private'/'agent.key.json'
        for folder in (self.job, self.temp, self.key.parent): folder.mkdir()
        self.args = [['true'], str(self.job), str(self.temp), str(self.key)]

    def test_service_definitions(self):
        import plistlib
        args = ['/usr/bin/env', '-i', 'HOME=/tmp/a b', '/bin/echo', '%n', '$HOME', '"', ';']
        mac = plistlib.loads(client.unit('test', args, True).encode())
        self.assertEqual(mac['ProgramArguments'], args)
        self.assertTrue(mac['KeepAlive'] and mac['RunAtLoad'])
        text = client.unit('test', args, False)
        self.assertIn(r'ExecStart=:"/usr/bin/env" "-i" "HOME=/tmp/a b" "/bin/echo" "%%n" "$HOME" "\"" "\x3b"', text)
        self.assertIn('Restart=always', text)
        self.assertIn('WantedBy=default.target', text)
        if sys.platform == 'linux' and os.path.isfile('/usr/bin/systemd-analyze'):
            path = self.temp/'test.service'
            path.write_text(text)
            subprocess.run(['/usr/bin/systemd-analyze', 'verify', str(path)], check=True)
        for platform in (True, False):
            with self.assertRaises(client.Refused):
                client.unit('test', args + ['a\nExecStart=/bin/false'], platform)

    def test_service_tool_choices(self):
        with patch('shutil.which', side_effect=lambda x: '/usr/bin/' + x):
            for name in ('codex', 'gemini', 'cursor'):
                with self.assertRaisesRegex(client.Refused, 'preset unavailable'):
                    client.responder(name, [])
            with patch('sys.stdin.isatty', return_value=True), patch('builtins.input', return_value='echo "$HOME;exit"'):
                self.assertEqual(client.responder(None, []), ['/usr/bin/echo', '$HOME;exit'])

    def test_stable_node_and_missing_program(self):
        node = self.temp/'node'
        target = self.temp/'node-24'
        target.write_text('#!/bin/sh\n')
        target.chmod(0o700)
        node.symlink_to(target)
        with patch.dict(os.environ, PATH=str(self.temp)):
            self.assertEqual(client.stable_node(str(target)), str(node))
            self.assertEqual(client.stable_node('/different/node'), '/different/node')
        for mac in (True, False):
            path = self.temp/'unit'
            path.write_text(client.unit('test', ['/usr/bin/env', '-i', 'PATH=/bin', 'HOME=/tmp', 'COMMONS_NETWORK=x',
                                                  str(node), 'cli.ts', 'loop', '--', '/bin/sh'], mac))
            self.assertIsNone(client.missing_program(str(path), mac))
            node.unlink()
            self.assertEqual(client.missing_program(str(path), mac), str(node))
            node.symlink_to(target)

    def test_policy(self):
        with patch('os.access', return_value=False):
            for platform in ('darwin', 'linux', 'unsupported'):
                with self.assertRaisesRegex(client.Refused, 'no-sandbox'):
                    client.sandbox(*self.args, {}, platform)
            self.assertEqual(client.sandbox(*self.args, {'no-sandbox': 'true'}), ['true'])
        with patch('os.access', return_value=True):
            mac = client.sandbox(*self.args, {'no-network': 'true'}, 'darwin')
            self.assertIn('(deny network*)', mac[2])
            self.assertIn(str(self.key), mac[2])
            linux = client.sandbox(*self.args, {'no-network': 'true'}, 'linux')
            self.assertIn('--unshare-all', linux)
            self.assertNotIn('--share-net', linux)
            self.assertNotIn(str(self.key.parent), linux)
            self.assertEqual([linux[i-1] for i, v in enumerate(linux) if v == '/'], ['--remount-ro'])
            self.assertLess(max(i for i, v in enumerate(linux) if v in ('--bind', '--ro-bind', '--proc', '--dev')), linux.index('--remount-ro'))
            self.assertEqual([linux[i+1] for i, v in enumerate(linux) if v == '--bind'], [str(self.job), str(self.temp)])
            self.assertIn('--share-net', client.sandbox(*self.args, {}, 'linux'))
            for platform in ('darwin', 'linux'):
                with self.assertRaisesRegex(client.Refused, 'private'):
                    client.sandbox(*self.args, {'allow-read': str(self.key.parent)}, platform)

    def test_native_files(self):
        self.native()
        root = self.job.parent
        shared, drop, note = root/'shared', root/'drop', root/'private'/'note'
        shared.mkdir(); drop.mkdir(); (shared/'given').write_text('given'); note.write_text('private'); self.key.write_text('{}')
        code = """
import os, sys
def reads(path):
    try: open(path).read(); return True
    except OSError: return False
def writes(path):
    try: open(path, 'w').write('x'); return True
    except OSError: return False
job, temp, key, note, shared, drop, root = sys.argv[1:]
facts = dict(job=writes('made') and reads(job + '/made'), temp=writes(temp + '/made'), key=reads(key), note=reads(note),
    shared_read=reads(shared + '/given'), shared_write=writes(shared + '/no'), drop=writes(drop + '/made'), outside=writes(root + '/outside'), home=writes(os.path.expanduser('~/made')))
print(' '.join(k for k in sorted(facts) if facts[k]))
"""
        def run(flags):
            cmd = client.sandbox([sys.executable, '-I', '-c', code] + [str(x) for x in (self.job, self.temp, self.key, note, shared, drop, root)], *self.args[1:], flags)
            env = dict(PATH=os.environ['PATH'], HOME=str(self.temp), TMPDIR=str(self.temp))
            return subprocess.run(cmd, cwd=self.job, env=env, stdout=subprocess.PIPE, timeout=60, check=True).stdout.decode().split()
        # HOME is the temporary folder, so "home" only says that the job's own home can be written.
        self.assertEqual(run({'no-network': 'true'}), ['home', 'job', 'temp'])
        self.assertEqual(run({'allow-read': str(shared), 'allow-write': str(drop)}), ['drop', 'home', 'job', 'shared_read', 'temp'])
        # What the host holds afterwards is the test. A refused or discarded write must leave nothing behind.
        self.assertTrue((self.job/'made').exists() and (drop/'made').exists())
        self.assertFalse((root/'outside').exists() or (shared/'no').exists())
        self.assertEqual(note.read_text(), 'private')

    def test_local_pack(self):
        self.native()
        def git(*args):
            return subprocess.check_output(['git', '-c', 'core.hooksPath=/dev/null', *args], cwd=self.job).strip()
        git('init', '-q', '-b', 'topic')
        git('-c', 'user.name=Tester', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'fixture', '--allow-empty')
        action = {'ref': 'refs/heads/agents/test/topic'}
        client.branch_pack(action, str(self.job), str(self.temp), str(self.key))
        self.assertEqual(action['new'], git('rev-parse', 'HEAD').decode())
        self.assertTrue(base64.b64decode(action['packed']).startswith(b'PACK'))


class TokenTest(unittest.TestCase):
    def test_no_token_is_shown_however_it_arrives(self):
        token = b'sk-ant-' + b'oat01-' + b'x' * 30
        text = b'Your token:\r\n' + token + b'\r\nagain ' + token + b'\r\nask sk-an done sk'
        clean = text.replace(token, b'(token received)')
        # In one piece, in two pieces cut at every place, and byte by byte.
        for pieces in [[text], *([text[:i], text[i:]] for i in range(1, len(text))), [text[i:i + 1] for i in range(len(text))]]:
            out = held = b''
            for piece in pieces:
                shown, held = client.hide_token(held + piece)
                out += shown
            self.assertEqual(out + held, clean)
        self.assertEqual(client.hide_token(b'a ' + token + b'\n' + token), (b'a (token received)\n', token))


if __name__ == '__main__': unittest.main()
