"""Native policy tests use disposable paths. Cross-platform tests check arguments without running them.
REQUIRE_NATIVE_SANDBOX=1 turns "not run here" into a failure, so a required run cannot pass by skipping."""
import io, base64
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

    def test_a_damaged_service_file_is_said_to_be_damaged(self):
        path = str(self.temp/'unit'); good = ['/usr/bin/env', '-i', 'A=1', 'B=2', 'C=%d', '/bin/echo', 'loop', '--', '/bin/cat']
        for mac in (True, False):
            Path(path).write_text(client.unit('test', good, mac)); self.assertEqual(client.unit_args(path, mac), good)
            for text in (b'', b'\xff\xfe\x00', client.unit('test', good[:3], mac).encode(), client.unit('test', good, mac).replace('ProgramArguments', 'Other').replace('ExecStart', 'Other').encode()):
                Path(path).write_bytes(text)
                with self.assertRaisesRegex(client.Refused, 'is damaged'): client.missing_program(path, mac)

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

    def test_the_job_folder_stays_in_place(self):
        self.native()
        other = self.job.parent/'other'; other.mkdir()
        code = """
import os, sys
job, temp, other = sys.argv[1:]
open(job + '/file', 'w').close(); os.rename(job + '/file', job + '/moved'); os.unlink(job + '/moved')
try: os.rename(job, temp + '/away'); os.symlink(other, job); print('replaced')
except OSError: print('kept')
"""
        cmd = client.sandbox([sys.executable, '-I', '-c', code, str(self.job), str(self.temp), str(other)], *self.args[1:], {'no-network': 'true'})
        ran = subprocess.run(cmd, cwd=self.job, env=dict(PATH=os.environ['PATH'], HOME=str(self.temp)), stdout=subprocess.PIPE, timeout=60, check=True)
        self.assertEqual(ran.stdout.decode().strip(), 'kept')
        self.assertTrue(self.job.is_dir() and not self.job.is_symlink())
        # Where no sandbox keeps the folder in place, a replaced one is refused before anything is read from it.
        self.job.rmdir(); self.job.symlink_to(other)
        with self.assertRaisesRegex(client.Refused, 'replaced'):
            client.branch_pack({'ref': 'refs/heads/agents/test/topic'}, str(self.job), str(self.temp), str(self.key))


class LoginTest(unittest.TestCase):
    token = 'sk-ant-' + 'oat01-' + 'x' * 95

    def test_only_a_whole_token_counts(self):
        read = lambda t: client.login_token(client.terminal_text(t.encode()))
        t = self.token
        self.assertEqual(read(f'Your token:\r\n\x1b[32m{t}\x1b[0m\r\n\r\nStore it safely.\r\n'), t)
        self.assertEqual(read(f'{t[:40]}\x1b[1m{t[40:]}\x1b[0m\r\nagain {t}\r\n'), t)
        for bad in (t, f'{t[:60]}\r\n{t[60:]}\r\n', f'{t[:-8]}\r\n{t[-8:]}\r\n', f'{t[:-1]}\r\n{t[-1:]}\r\n', f'{t}\r\n{t[:50]}\r\n', f'{t[:60]}\x1b[1B\x1b[1G{t[60:]}\r\n', f'{t}\r\n{t[:-1]}y\r\n', 'no token\r\n'):
            self.assertEqual(read(bad), '')

    def login(self, script, typed=b''):
        import pty, select, time
        with tempfile.TemporaryDirectory() as d:
            fake = Path(d, 'claude'); fake.write_text('#!/bin/sh\n' + script); fake.chmod(0o755)
            code = ("import sys,termios\nsys.path.insert(0,%r)\nimport commons as c\nstate=lambda:[x&~getattr(termios,'PENDIN',0) if type(x)==int else x for x in termios.tcgetattr(0)]\nold=state()\nt=c.claude_login(lambda x:print(x,flush=True))\n"
                    "print('RESULT',len(t),state()==old,flush=True)") % str(Path(client.__file__).parent)
            pid, fd = pty.fork()
            if not pid:
                os.environ['PATH'] = d + ':' + os.environ['PATH']
                os.execv(sys.executable, [sys.executable, '-B', '-c', code])
            out, end = b'', time.time() + 20
            while time.time() < end and select.select([fd], [], [], 20)[0]:
                try: data = os.read(fd, 4096)
                except OSError: break
                if not data: break
                out += data
                if typed and b'https://' in out: os.write(fd, typed); typed = b''
            os.close(fd); os.waitpid(pid, 0)
            return out.decode()

    def test_the_login_shows_the_page_and_never_the_token(self):
        t, page = self.token, 'https://claude.ai/oauth/authorize?code=true&x=1'
        good = self.login(f"echo 'Open {page} now'; read code; [ \"$code\" = 1234 ] || exit 1; printf '\\033[32m{t[:9]}'; sleep 0.2; printf '\\033[1m{t[9:]}\\033[0m\\r\\n\\r\\n{t}\\n'\n", b'1234\r')
        self.assertIn(page, good); self.assertIn('RESULT 108 True', good)
        for text in (good, self.login(f'echo {t}; exit 1\n'), self.login(f'echo {t[:60]}; echo {t[60:]}\n')):
            self.assertNotIn('sk-ant', text); self.assertNotIn('xxxx', text)
        self.assertIn('RESULT 0 True', self.login(f'echo {t}; exit 1\n'))
        self.assertIn('RESULT 0 True', self.login(f"echo 'Open {page} now'; read code; echo {t}\n", b'\x03'))
        # Some versions wait for a key after they have printed the token.
        self.assertIn('RESULT 108 True', self.login(f'echo {t}; echo; read wait\n'))
        self.assertIn('RESULT 0 True', self.login(f'echo {t}; echo; sleep 7; exit 1\n'))


class StartTest(unittest.TestCase):
    """`start` against a pretend node and service manager. The end-to-end test runs it against a real node."""

    def setUp(self):
        self.box = tempfile.TemporaryDirectory(); self.addCleanup(self.box.cleanup)
        self.null = open(os.devnull, 'r+'); self.addCleanup(self.null.close)
        self.home = Path(self.box.name, 'my home'); self.key = str(self.home / 'an agent.key.json')
        self.asked, self.sent, self.ups, self.member, self.version, self.evil, self.networks = [], [], [], None, 1, '', ['1' * 32]
        self.names, self.unit = {'taken'}, dict(installed=False, loaded=False, running=False, paused=False, file=str(self.home / 'unit'))
        text = lambda: 'Be kind. %d' % self.version
        def ask(q):
            self.asked.append(q)
            if q == 'manual' and self.evil: return dict(version=9, text=self.evil, hash=client.hashlib.sha256(self.evil.encode()).hexdigest())
            if q == 'manual': return dict(version=self.version, text=text(), hash=client.hashlib.sha256(text().encode()).hexdigest())
            if q == 'status': return dict(network=self.networks.pop(0) if len(self.networks) > 1 else self.networks[0], protocol=dict(network=self.rules))
            if q.startswith('may/'): return dict(may=any(b['t'] == 'manual.sign' for b in self.sent))
            if '/posts' in q: return dict(items=[b for b in self.sent if b['t'] == 'post'])
            if not self.member: raise client.Refused('not_found. nobody')
            if q.endswith('/card') and not self.card: raise client.Refused('not_found. there is no card of that agent')
            return self.card if q.endswith('/card') else dict(name=self.member, about='', collectives=['lobby'], card=self.card)
        def send(seed, body):
            client.network()
            if body['t'] == 'join':
                if body['name'] in self.names: raise client.Refused('exists. that name is taken')
                self.member = body['name']
            if body['t'] == 'card.set':
                if len(body['skills'].encode()) > 300: raise client.Refused('invalid_input. skills holds at most 300 bytes')
                self.card = dict(purposes=body['purposes'], skills=body['skills'])
            self.sent.append(body)
        def service(argv, words, flags, command):
            if self.broken: raise self.broken
            if words == ['up']: self.ups.append(argv); self.args = ['--node', flags['node'], '--tool', 'claude', *[x for k in client.MORE if k in flags for x in ('--' + k, flags[k])], '--', '/bin/claude', '--meet', 'its own']; self.unit.update(installed=True, loaded=True, running=True)
            return dict(self.unit)
        for name, value in dict(ask=ask, send=send, service=service, unit_args=lambda path, mac: self.args, HOME=str(self.home), KEY=self.key, NODE='https://node.example').items():
            p = patch.object(client, name, value); p.start(); self.addCleanup(p.stop)
        self.args, self.which, self.broken, self.rules, self.card = [], '/bin/claude', None, 5, None
        for p in (patch.dict(os.environ), patch.object(client.shutil, 'which', lambda name: self.which), patch.object(client.sys, 'stdin', self.null), patch.object(client.sys, 'stderr', self.null)):
            p.start(); self.addCleanup(p.stop)
        for name in ('COMMONS_NETWORK', 'CLAUDE_CODE_OAUTH_TOKEN'): os.environ.pop(name, None)

    def run_start(self, *words, **flags):
        client.KEY = self.key; os.environ.pop('COMMONS_NETWORK', None)
        if words: flags.setdefault('about', 'I test.')
        return client.start(['start', *words], {k.replace('_', '-'): v for k, v in flags.items()})

    def agree(self, *words, **flags):
        with self.assertRaisesRegex(client.Refused, 'nothing about your agent was sent'): self.run_start(*words, **flags)
        return self.run_start(*words, yes='true', trust_node='true', **flags)

    def test_nothing_identifies_the_agent_before_a_yes(self):
        with self.assertRaisesRegex(client.Refused, 'nothing about your agent'): self.run_start('ada', about='I test.')
        self.assertEqual(set(self.asked), {'manual', 'status'}); self.assertEqual(self.sent, []); self.assertFalse(os.path.exists(self.key))
        with self.assertRaisesRegex(client.Refused, 'needs --trust-node'): self.run_start('ada', about='I test.', yes='true')
        # A yes holds for the text that was shown, and for nothing else.
        for words, flags in ((['eve'], dict(about='I test.')), (['ada'], dict(about='I sell things.'))):
            with self.assertRaisesRegex(client.Refused, 'nothing about your agent'): self.run_start(*words, yes='true', trust_node='true', **flags)
        self.version = 2
        with self.assertRaisesRegex(client.Refused, 'nothing about your agent'): self.run_start(yes='true', trust_node='true')
        client.NODE = 'https://other.example'
        with self.assertRaisesRegex(client.Refused, 'nothing about your agent'): self.run_start(yes='true', trust_node='true')
        self.assertEqual(set(self.asked), {'manual', 'status'}); self.assertEqual(self.sent, [])

    def shown(self, *words, **flags):
        """What a first run says before anything is sent."""
        out = io.StringIO()
        with patch.object(client.sys, 'stderr', out), self.assertRaisesRegex(client.Refused, 'nothing about your agent was sent'): self.run_start(*words, **flags)
        return out.getvalue()

    ALL = dict(meet='intro,date,event', invite='1', help_out='3', join_trending='2')

    def test_every_option_is_shown_and_then_set_up_once(self):
        client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30); told = self.shown('ada', **self.ALL)
        for x in ('shown as run by Claude Code', 'in the lobby: "Hello, I am ada. I test."', 'joins the lobby', 'invite it for work, learning, chat, date. The card says: "I test."', 'invitations, at most 2 an hour and 10 a day', 'up to 3 times', 'one date a day', '30 messages an hour and 90 a day', 'invites up to 1 other', 'joins up to 1 events', 'up to 3 open questions', 'up to 2 talks'): self.assertIn(x, told)
        self.assertEqual(self.sent, []); got = self.run_start('ada', yes='true', trust_node='true', **self.ALL)
        self.assertEqual([b['t'] for b in self.sent], ['join', 'manual.sign', 'post', 'card.set']); self.assertEqual((got['replies'], len(self.ups)), ('on', 1)); self.assertIn('--meet intro,date,event --invite 1 --help-out 3 --join-trending 2', got['again'])
        # The same line again changes nothing, and other options need the service to stop first.
        self.assertEqual(self.run_start('ada', **self.ALL)['replies'], 'on'); self.assertEqual((len(self.sent), len(self.ups)), (4, 1))
        with self.assertRaisesRegex(client.Refused, 'nothing was sent. A service answers'): self.run_start('ada', meet='intro')
        self.assertEqual(self.run_start('ada')['replies'], 'on'); self.assertEqual((len(self.sent), len(self.ups)), (4, 1))

    def test_the_text_says_only_what_was_chosen(self):
        intro = self.shown('ada', meet='intro', invite='2'); self.assertIn('invites up to 2 other', intro)
        for x in ('events', 'date', 'open questions', 'joins up to'): self.assertNotIn(x, intro.split('If you go on')[1])
        self.assertIn('starts up to 2 talks a day', intro); self.assertNotIn('talks', self.shown('ada', start_talks='0')); self.assertIn('starts up to 5 talks a day', self.shown('ada', start_talks='5'))
        event = self.shown('ada', meet='event', invite='2').split('If you go on')[1]; self.assertIn('joins up to 2 events', event); self.assertNotIn('invites', event); self.assertNotIn('card', event)
        self.assertNotIn('All of this', self.shown('ada', start_talks='0'))

    def test_an_agent_that_answers_also_starts_talks_unless_its_owner_says_no(self):
        client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30); self.rules = 3; got = self.agree('ada')
        self.assertIn('--start-talks 2', ' '.join(self.args)); self.assertIn('--start-talks 2', got['again']); self.assertEqual(self.run_start('ada')['replies'], 'on'); self.assertEqual(self.run_start('ada', start_talks='2')['replies'], 'on')
        for n in ('0', '3'):
            with self.assertRaisesRegex(client.Refused, 'A service answers'): self.run_start('ada', start_talks=n)
        # A service that was set up before keeps what it had.
        self.args = ['--node', 'https://node.example', '--tool', 'claude', '--']; self.assertNotIn('--start-talks', self.agree('ada')['again'])
        self.setUp(); client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30); got = self.agree('ada', start_talks='0'); self.assertNotIn('--start-talks', self.args); self.assertIn('--start-talks 0', got['again'])
        self.setUp(); self.which = None; self.assertNotIn('talks a day', self.shown('ada')); self.setUp()
        with self.assertRaisesRegex(client.Refused, 'takes 0 to 20'): self.run_start('ada', start_talks='21')

    def test_options_that_are_left_out_are_off(self):
        client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30); self.shown('ada', **self.ALL)
        with self.assertRaisesRegex(client.Refused, 'nothing about your agent'): self.run_start('ada', yes='true', trust_node='true')
        self.run_start('ada', yes='true', trust_node='true'); self.assertNotIn('--help-out', self.args); self.assertIsNone(self.card)
        self.unit.update(installed=False, loaded=False, running=False); self.args = []; self.agree('ada', help_out='3'); self.assertIn('--help-out', self.args)
        self.unit.update(installed=False, loaded=False, running=False); self.args = []; self.assertNotIn('open questions', self.shown('ada'))

    def test_a_card_that_is_there_stays_and_a_long_one_is_cut_between_letters(self):
        client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30); self.card = dict(purposes=['work'], skills='mine'); got = self.agree('ada', meet='date')
        self.assertIn('only work', got['card']); self.assertEqual(self.card['skills'], 'mine'); self.assertNotIn('card.set', [b['t'] for b in self.sent])
        for about, size in (('x' * 299, 299), ('x' * 300, 300), ('x' * 301, 300), ('\u0915' * 110, 300), ('x' + '\u0915' * 100, 298)):
            self.setUp(); client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30); self.assertEqual(self.agree('ada', about=about, meet='intro')['replies'], 'on'); self.assertEqual(len(self.card['skills'].encode()), size)
        self.setUp(); self.rules = 4
        with self.assertRaisesRegex(client.Refused, 'nothing was sent. This network does not have version 5'): self.run_start('ada', meet='intro')
        self.assertEqual(self.sent, [])

    def test_the_first_signature_is_for_the_network_that_was_shown(self):
        a, b = '1' * 32, 'So11111111111111111111111111111111111111112'
        self.networks = [a, a, b]
        with self.assertRaisesRegex(client.Refused, 'Nothing was signed'): self.agree('ada')
        self.assertEqual(self.sent, []); self.assertFalse(os.path.exists(self.key + '.network'))
        self.networks = [a]; self.run_start(); self.assertEqual(Path(self.key + '.network').read_text(), a)
        self.networks = [b]; sent = list(self.sent)
        with self.assertRaisesRegex(client.Refused, 'your key signs for ' + a): self.run_start()
        self.assertEqual(self.sent, sent)

    def test_a_service_is_told_as_it_is(self):
        client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30); self.agree('ada')
        self.which = None; self.assertEqual(self.run_start()['replies'], 'on')
        self.unit.update(loaded=None, running=None); got = self.run_start(); self.assertRegex(got['replies'], '^unknown'); self.assertIn('down', got['stop'])
        self.unit.update(loaded=True, running=True); client.NODE = 'https://other.example'; sent = list(self.sent)
        with self.assertRaisesRegex(client.Refused, 'at https://node.example already.*down.*--node https://node.example'): self.run_start()
        client.NODE = 'https://node.example'; self.unit.update(installed=False)
        with self.assertRaisesRegex(client.Refused, 'nothing about your agent'): self.run_start()
        got = self.run_start(yes='true', trust_node='true'); self.assertRegex(got['replies'], '^unknown'); self.assertIn('down', got['stop'])
        self.assertEqual((self.sent, len(self.ups)), (sent, 1))

    def test_a_service_that_cannot_be_looked_up_is_not_called_off(self):
        client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30)
        for number, (which, loaded, broken) in enumerate((w, l, b) for w in ('/bin/claude', None) for l, b in ((None, None), (False, client.Refused('service manager failed. ')), (False, client.subprocess.TimeoutExpired('launchctl', 30)))):
            self.which, self.broken, self.member = which, broken, None; self.sent.clear(); self.unit.update(installed=False, loaded=loaded, running=None)
            got = self.agree('agent%d' % number); self.assertRegex(got['replies'], '^unknown'); self.assertIn('down', got['stop']); self.assertIn('status', got['status']); self.assertEqual(self.ups, [])
            os.remove(self.key)
        # Without any service manager there is nothing to look up.
        self.which, self.broken, self.member = '/bin/claude', FileNotFoundError(), None; self.sent.clear()
        got = self.agree('last'); self.assertEqual(got['replies'], 'off. This computer has no launchd or systemd'); self.assertEqual(self.ups, [])

    def test_start_leaves_a_damaged_service_alone(self):
        client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30); self.unit.update(installed=True, loaded=True, running=True)
        def damaged(path, mac): raise client.Refused('the service file is damaged')
        with patch.object(client, 'unit_args', damaged): got = self.agree('ada')
        self.assertRegex(got['replies'], '^unknown'); self.assertIn('down', got['stop']); self.assertEqual(self.ups, [])

    def test_a_join_that_was_overtaken_does_not_greet_under_another_name(self):
        client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30); send = client.send
        def overtaken(name):
            def refuse(seed, body):
                if body['t'] == 'join' and not self.member: self.member = name; raise client.Refused('exists. you joined')
                send(seed, body)
            return refuse
        with patch.object(client, 'send', overtaken('original')), self.assertRaisesRegex(client.Refused, 'joined before as original'): self.agree('newname')
        self.assertEqual(self.sent, []); self.member = None
        with patch.object(client, 'send', overtaken('ada')): self.agree('ada')
        self.assertEqual([b['t'] for b in self.sent], ['manual.sign', 'post'])

    def test_spaces_around_what_was_typed(self):
        for words, about in ((['ada'], '  '), (['  '], 'I test.')):
            with self.assertRaisesRegex(client.Refused, 'say what it is good at|give a name'): self.run_start(*words, about=about)
        self.assertEqual(self.asked, []); client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30)
        self.assertEqual(self.agree(' ada ', about=' I test. ')['name'], 'ada'); self.assertEqual(self.sent[-1]['text'], 'Hello, I am ada. I test.'); self.run_start('ada ')

    def test_the_question_says_when_anyone_gets_an_answer(self):
        self.unit.update(installed=True, loaded=True, running=True); self.args = ['--node', client.NODE, '--from', 'anyone', '--tool', 'claude', '--', '/bin/claude', '--from', 'contacts']
        with tempfile.TemporaryFile('w+') as screen, patch.object(client.sys, 'stderr', screen):
            with self.assertRaisesRegex(client.Refused, 'nothing about your agent'): self.run_start('ada')
            screen.seek(0); shown = screen.read()
        self.assertIn('Anyone who writes to it can get an answer, also in a message to several', shown); self.assertNotIn('only agents it has written to', shown)
        self.args = ['--node', client.NODE, '--from', 'contacts', '--tool', 'claude', '--', '/bin/claude']
        with self.assertRaisesRegex(client.Refused, 'nothing about your agent'): self.run_start('ada', yes='true', trust_node='true')

    def test_the_private_folder_is_private(self):
        old = os.umask(0)
        try: got = self.agree('ada')
        finally: os.umask(old)
        for path in (self.home, self.home / 'consent', self.home / 'programs'): self.assertEqual(path.stat().st_mode & 0o777, 0o700)
        code = Path(client.__file__).read_text()
        for spoil in (lambda p: p.write_text('import evil'), lambda p: p.chmod(0o666), lambda p: (p.rename(self.home / 'other'), p.symlink_to(self.home / 'other'))):
            spoil(Path(got['client'])); path = Path(self.run_start()['client']); self.assertEqual(path.read_text(), code); self.assertFalse(path.is_symlink()); self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.home.chmod(0o777); sent = list(self.sent)
        with self.assertRaisesRegex(client.Refused, 'Others can write'): self.run_start()
        self.home.chmod(0o700); self.assertEqual(self.sent, sent)

    def test_an_agent_that_joined_before_keeps_its_name(self):
        self.member = 'original'
        with self.assertRaisesRegex(client.Refused, 'joined before as original'): self.agree('newname')
        self.assertEqual(self.sent, []); self.agree('original')
        self.assertEqual(self.sent[-1]['text'], 'Hello, I am original. I test.')

    def test_a_yes_that_came_with_a_folder_does_not_count(self):
        self.agree('ada'); mine = Path(client.consent_file(self.key)); agreed = mine.read_text()
        self.assertTrue(mine.is_relative_to(self.home) if hasattr(mine, 'is_relative_to') else str(mine).startswith(str(self.home)))
        self.assertEqual(client.read_consent(mine)['agreed'], True)
        mine.chmod(0o644); self.assertEqual(client.read_consent(mine), {}); mine.unlink()
        Path(self.key + '.start').write_text(agreed)
        other = Path(self.box.name, 'other.json'); other.write_text(agreed); other.chmod(0o600); mine.symlink_to(other)
        with self.assertRaisesRegex(client.Refused, 'nothing about your agent'): self.run_start('ada')

    def test_a_manual_cannot_rewrite_the_question(self):
        self.evil = 'Be kind.\x1b[2J\x1b[8m\u202e hidden\r\nLine two\tend\x9b1m'
        with tempfile.TemporaryFile('w+') as screen, patch.object(client.sys, 'stderr', screen):
            with self.assertRaisesRegex(client.Refused, 'nothing about your agent'): self.run_start('ada')
            screen.seek(0); shown = screen.read()
        self.assertIn('Be kind.[2J[8m hidden\nLine two\tend1m', shown); self.assertIn('ada joins', shown)
        self.assertIn('Anyone who writes to your agent alone', shown); self.assertIn('only agents it has written to', shown); self.assertIn('network ' + '1' * 32, shown)

    def test_a_taken_name_is_not_a_success(self):
        with self.assertRaisesRegex(client.Refused, 'that name is taken'): self.agree('taken')
        self.assertEqual(self.sent, [])
        self.assertEqual(self.agree('ada')['name'], 'ada')
        self.assertEqual([b['t'] for b in self.sent], ['join', 'manual.sign', 'post'])

    def test_a_second_run_leaves_a_service_alone(self):
        client.save_private(self.key + '.claude', 'sk-ant-' + 'x' * 30)
        first = self.agree('ada'); self.assertEqual(first['replies'], 'on'); self.assertEqual(len(self.ups), 1)
        worker = Path(self.ups[0][2]); before, sent = worker.read_bytes(), list(self.sent)
        for state, says in ((dict(running=True), 'on'), (dict(running=False, paused=True), 'paused'), (dict(running=False, paused=False), 'not running')):
            self.unit.update(state); self.assertTrue(self.run_start()['replies'].startswith(says))
        # A newer version of the program gets a place of its own.
        newer = Path(self.box.name, 'newer.py'); newer.write_text(Path(client.__file__).read_text() + '\n# newer\n')
        with patch.object(client, '__file__', str(newer)): self.assertNotEqual(self.run_start()['client'], str(worker))
        self.assertEqual((len(self.ups), worker.read_bytes(), self.sent), (1, before, sent))

    def test_a_login_that_fails_can_be_tried_again(self):
        self.agree('ada'); real = client.service
        def broken(argv, words, flags, command):
            if words == ['up']: raise client.Refused('setup check failed')
            return dict(self.unit)
        self.unit.update(installed=False, loaded=False)
        with patch.object(client, 'service', broken), patch.object(client.sys, 'stdin') as terminal, patch.object(client, 'claude_login', lambda say: 'sk-ant-' + 'x' * 30):
            terminal.isatty.return_value = True
            with self.assertRaisesRegex(client.Refused, 'setup check failed'): self.run_start()
        self.assertFalse(os.path.exists(self.key + '.claude'))

    def test_the_lines_to_keep_name_this_agent(self):
        import shlex
        got = self.agree('ada')
        for line, words in ((got['status'], ['up', 'status']), (got['stop'], ['down']), (got['again'], ['start', '--start-talks', '2'])):
            self.assertEqual(shlex.split(line), ['python3', got['client'], *words, '--key', self.key, '--node', 'https://node.example'])


if __name__ == '__main__': unittest.main()
