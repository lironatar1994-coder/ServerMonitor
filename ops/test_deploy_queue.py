import concurrent.futures
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

from deploy_queue import run, locked


class DeployQueue(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def job(self, app, script='pass', timeout=3):
        return run(app, 'a' * 40, [sys.executable, '-c', script], self.root, timeout, 0.02)

    def state(self):
        return json.loads((self.root / 'state.json').read_text())

    def wait_for(self, condition):
        end = time.monotonic() + 3
        while time.monotonic() < end:
            if condition():
                return
            time.sleep(0.01)
        self.fail('queue state did not arrive')

    def test_serial_fifo_and_nonzero(self):
        with concurrent.futures.ThreadPoolExecutor(3) as pool:
            flag = self.root / 'ready'
            first = pool.submit(self.job, 'gameprototype',
                                f'import time,os\nwhile not os.path.exists({str(flag)!r}): time.sleep(0.02)')
            try:
                self.wait_for(lambda: (self.root / 'state.json').exists() and self.state()['active'][0]['status'] == 'running')
                second = pool.submit(self.job, 'bestpresent-en', 'raise SystemExit(6)')
                self.wait_for(lambda: len(self.state()['active']) == 2)
                third = pool.submit(self.job, 'server-monitor')
                self.wait_for(lambda: len(self.state()['active']) == 3)
                self.assertEqual([j['status'] for j in self.state()['active']], ['running', 'waiting', 'waiting'])
            finally:
                flag.touch()
            self.assertEqual([first.result(), second.result(), third.result()], [0, 6, 0])
        state = self.state()
        self.assertFalse(state['active'])
        history = state['history'][::-1]
        self.assertEqual([h['status'] for h in history], ['success', 'failed', 'success'])
        self.assertTrue(all(a['finished'] <= b['started'] for a, b in zip(history, history[1:])))
        self.assertNotIn('SystemExit', json.dumps(state))
        self.assertEqual((self.root / 'state.json').stat().st_mode & 0o777, 0o600)

    def test_stale_owner_timeout_and_invalid_input(self):
        with locked(self.root) as state:
            state['active'].append({'owner': 'old:1:0', 'status': 'running'})
        self.assertEqual(self.job('dfus-reuven'), 0)
        self.assertEqual(self.state()['history'][1]['status'], 'interrupted')
        with self.assertRaises(ValueError):
            self.job('../../etc')
        with self.assertRaises(FileNotFoundError):
            run('server-monitor', 'b' * 40, ['/missing/no-such-command'], self.root)
        self.assertFalse(self.state()['active'])
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            first = pool.submit(self.job, 'bestpresent', 'import time; time.sleep(0.35)')
            self.wait_for(lambda: len(self.state()['active']) == 1)
            self.assertEqual(self.job('server-monitor', 'raise SystemExit(1)', 0.05), 75)
            self.assertEqual(first.result(), 0)
        self.assertEqual(self.state()['history'][1]['status'], 'expired')

    def test_running_legacy_installer_holds_queue(self):
        legacy = self.root / 'other.lock'
        command = [sys.executable, '-c', 'pass']
        with legacy.open('w') as fp:
            fcntl.flock(fp, fcntl.LOCK_EX)
            self.assertEqual(run('server-monitor', 'b'*40, command, self.root, 0.03, 0.01, [legacy]), 75)
            self.assertNotIn('started', self.state()['history'][0])
        self.assertEqual(run('server-monitor', 'b'*40, command, self.root, 1, 0.01, [legacy]), 0)

    @unittest.skipUnless(os.geteuid() == 0, 'root CLI')
    def test_pipe_install_preserves_stdin(self):
        outcome = subprocess.run([sys.executable, '-c',
            "from deploy_queue import run; from pathlib import Path; import sys; "
            "sys.exit(run('gameprototype', 'b' * 40, ['bash','-s','--','ok'], Path(sys.argv[1])))",
            str(self.root)], cwd=Path(__file__).parent, input='test "$1" = ok || exit 3; echo received',
            text=True, capture_output=True, timeout=5)
        self.assertEqual(outcome.returncode, 0)
        self.assertEqual(outcome.stdout, 'received\n')
