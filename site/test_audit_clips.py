import os
import json, subprocess, tempfile, unittest, hashlib
from pathlib import Path
from PIL import Image
import audit_clips as A
from unittest.mock import patch


def git(repo, *a, **env):
    return subprocess.run(['git', '-C', str(repo), '-c', 'user.name=t', '-c', 'user.email=t@t', *a], check=True, capture_output=True, text=True, env={**os.environ, **env}).stdout.strip()


class Audit(unittest.TestCase):
    def setUp(self):
        self.t = Path(tempfile.mkdtemp(dir=None))
        git(self.t, 'init', '-q')
        (self.t / 'a').write_text('1'); git(self.t, 'add', 'a'); git(self.t, 'commit', '-qm', 'redesign', GIT_COMMITTER_DATE='2026-01-01T00:00:00Z')
        self.base = git(self.t, 'rev-parse', 'HEAD')
        (self.t / 'a').write_text('2'); git(self.t, 'commit', '-qam', 'later')
        self.later = git(self.t, 'rev-parse', 'HEAD')
        self.old = git(self.t, 'rev-parse', 'HEAD~1')
        git(self.t, 'checkout', '-q', '-b', 'side', self.old ); (self.t / 'b').write_text('x'); git(self.t, 'add', 'b'); git(self.t, 'commit', '-qm', 'x')
        git(self.t, 'checkout', '-q', '-')
        self.assets = self.t / 'assets'; self.assets.mkdir()

    def clip(self, key, colors=((0, 0, 0), (255, 255, 255)), size=(20, 10)):
        frames = []
        for c in colors:
            im = Image.new('RGB', size, c)
            im.putpixel((0, 0), (255, 255, 255) if c == (0, 0, 0) else (0, 0, 0)) if c in ((0, 0, 0), (255, 255, 255)) else None
            frames.append(im)
        frames[0].save(self.assets / f'{key}.gif', save_all=True, append_images=frames[1:])
        frames[0].save(self.assets / f'{key}.png')
        h = lambda e: hashlib.sha256((self.assets / f'{key}.{e}').read_bytes()).hexdigest()
        return dict(command='miniperf version', output='0.1.0', exit=0, gif=h('gif'), png=h('png'), size=list(size), build=self.later)

    def run_audit(self, rows, req=None, pages=None):
        return A.audit(rows, req or self.base, folder=lambda k: self.assets, repo=self.t, pages=pages)

    def ran(self, key, command='miniperf run a.yaml'):
        return dict(self.clip(key), command=command, view='dashboard', output='Results: .miniperf/results/1\n')

    def test_a_run_in_the_dashboard_is_accepted(self):
        self.assertEqual(self.run_audit({'k': self.ran('k')}, pages={'k': {'p.html': 'miniperf run a.yaml'}}), {})

    def test_plan_only_clip_is_refused(self):
        for command in ('miniperf plan a.yaml --explain', 'miniperf compile a.yaml'):
            row = dict(self.clip('k'), command=command, output='plan')
            self.assertIn('no finished run', ' '.join(self.run_audit({'k': row})['k']))

    def test_filtered_run_is_refused(self):
        row = dict(self.ran('k'), view=None)
        self.assertIn('no finished run', ' '.join(self.run_audit({'k': row})['k']))

    def test_commands_without_a_test_run_need_none(self):
        for command in ('miniperf doctor a.yaml --json', 'miniperf init --output a.yaml', 'miniperf ai use codex'):
            self.assertEqual(self.run_audit({'k': dict(self.clip('k'), command=command)}), {}, command)

    def test_clip_from_an_older_build_is_refused(self):
        other = dict(self.clip('c'), build=self.old)
        found = self.run_audit({'a': self.clip('a'), 'b': self.clip('b'), 'c': other}, self.old)
        self.assertEqual(list(found), ['c'])
        self.assertIn('is older than the build of the other clips', found['c'][0])

    def test_a_new_clip_beside_older_ones_is_accepted(self):
        a, b = (dict(self.clip(k), build=self.old) for k in 'ab')
        self.assertEqual(self.run_audit({'a': a, 'b': b, 'c': self.clip('c')}, self.old), {})

    def test_clip_with_another_command_than_its_page_is_refused(self):
        found = self.run_audit({'k': self.ran('k')}, pages={'k': {'p.html': 'miniperf run a.yaml --json', 'q.md': 'miniperf run a.yaml'}})
        self.assertEqual(found, {'k': ['command is not shown on p.html']})

    def test_real_agent_check_is_refused(self):
        for text in ('No AI provider chosen yet. Checking codex, claude (one small request each)',
                     'AI provider: claude (detected on PATH as claude). Save it with'):
            row = dict(self.clip('k'), output=text)
            self.assertIn('real agent', ' '.join(self.run_audit({'k': row})['k']))

    def test_page_code_leaves_the_transcript_out(self):
        html = ('<figure><img data-motion="../assets/tours/k"><details class="transcript"><pre><code>miniperf run a.yaml</code></pre></details></figure>'
                '<pre><code><span>miniperf</span> run b.yaml &amp;&amp; true</code></pre>')
        self.assertEqual(A.page_code(html), 'miniperf run b.yaml && true')

    def test_every_snippet_that_the_recorder_copies_is_still_in_its_guide(self):
        import re, record_recipes
        source = Path(record_recipes.__file__).read_text()
        copied = re.findall(r"fence\('([^']+)',\s*'([^']+)'", source)
        self.assertGreater(len(copied), 10)
        for guide, marker in copied:
            with self.subTest(guide=guide, marker=marker):
                self.assertTrue(record_recipes.fence(guide, marker))

    def test_clean(self):
        self.assertEqual(self.run_audit({'k': self.clip('k')}), {})

    def test_missing_stamp(self):
        r = self.clip('k'); del r['build']
        self.assertIn('no build stamp', ' '.join(self.run_audit({'k': r})['k']))

    def test_redesign_accepts_either_history_and_rejects_their_predecessor(self):
        squash = git(self.t, 'rev-parse', 'side')
        with patch.object(A, 'REDESIGN', self.later), patch.object(A, 'PUBLIC_REDESIGN', squash):
            for build, expected in ((self.later, True), (squash, True), (self.old, False)):
                self.assertEqual(A.contains(build, self.later, self.t), expected)
        # A public clone has no original redesign commit.
        missing = '0' * 40
        with patch.object(A, 'REDESIGN', missing), patch.object(A, 'PUBLIC_REDESIGN', squash):
            self.assertTrue(A.contains(squash, missing, self.t))
            self.assertFalse(A.contains(self.old, missing, self.t))
            self.assertFalse(A.contains('f' * 40, missing, self.t))
        self.assertFalse(A.contains(squash, missing, self.t))

    def test_squashed_legacy_row_requires_the_archived_record(self):
        row = self.clip('legacy')
        row['build'] = 'f' * 40
        manifest = self.t / 'site/captures.json'
        manifest.parent.mkdir()
        manifest.write_text(json.dumps({'legacy': row}))
        git(self.t, 'add', 'site/captures.json')
        git(self.t, 'commit', '-qm', 'publish recordings')
        archive = git(self.t, 'rev-parse', 'HEAD')
        missing = '0' * 40
        with patch.object(A, 'REDESIGN', missing), patch.object(A, 'PUBLIC_REDESIGN', self.base), patch.object(A, 'PUBLIC_ARCHIVE', archive):
            self.assertEqual(self.run_audit({'legacy': row}, missing), {})
            row['command'] += ' --changed'
            self.assertIn('legacy', self.run_audit({'legacy': row}, missing))

    def test_control_capture_requires_its_command_at_the_stamped_revision(self):
        for key in ('example-ai-flow-control-branch-yaml', 'native-control-export', 'native-control-launch'):
            with self.subTest(key=key):
                row = self.clip(key)
                self.assertIn('recorded command', ' '.join(self.run_audit({key: row})[key]))
                manifest = self.t / 'site/captures.json'
                manifest.parent.mkdir(exist_ok=True)
                manifest.write_text(json.dumps({key: {'command': row['command']}}))
                git(self.t, 'add', 'site/captures.json')
                git(self.t, 'commit', '-qm', 'prepare recording')
                row['build'] = git(self.t, 'rev-parse', 'HEAD')
                self.assertEqual(self.run_audit({key: row}), {})
                row['command'] += ' --changed'
                self.assertIn(key, self.run_audit({key: row}))

    def test_older_build_rejected(self):
        r = self.clip('k'); r['build'] = self.old
        self.assertEqual(self.run_audit({'k': r}, self.later).get('k') and 'does not contain' in self.run_audit({'k': r}, self.later)['k'][0], True)

    def test_unrelated_branch_rejected(self):
        r = self.clip('k'); r['build'] = git(self.t, 'rev-parse', 'side')
        self.assertIn('k', self.run_audit({'k': r}, self.later))

    def test_leak_in_output(self):
        r = self.clip('k'); r['output'] = 'cd /home/someone/x'
        self.assertIn('leaks', ' '.join(self.run_audit({'k': r})['k']))

    def test_leak_only_on_screen(self):
        from record import STYLE_TEXT, STYLE_TUI, render
        for style in (STYLE_TEXT, STYLE_TUI):
            im = render(['$ miniperf run a.yaml', '\x1b[1;32msaved\x1b[0m \x1b[2m/home/someone/x\x1b[0m'], style, 24)
            im.save(self.assets / 'k.gif'); im.save(self.assets / 'k.png')
            h = lambda e: hashlib.sha256((self.assets / f'k.{e}').read_bytes()).hexdigest()
            r = dict(command='miniperf version', output='', gif=h('gif'), png=h('png'), size=list(im.size), build=self.later)
            self.assertEqual(self.run_audit({'k': r}), {'k': ["frame 1 shows '/home/'"]})

    def test_blank_frame(self):
        r = self.clip('k', colors=((9, 9, 9), (9, 9, 9)))
        self.assertIn('blank', ' '.join(self.run_audit({'k': r})['k']))

    def test_edited_file(self):
        r = self.clip('k'); r['gif'] = '0' * 64
        self.assertIn('SHA-256', ' '.join(self.run_audit({'k': r})['k']))

    def test_size_mismatch(self):
        r = self.clip('k'); r['size'] = [99, 99]
        self.assertIn('manifest says', ' '.join(self.run_audit({'k': r})['k']))


if __name__ == '__main__':
    unittest.main()
