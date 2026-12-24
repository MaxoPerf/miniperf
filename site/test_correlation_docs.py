"""Keep operational warnings ahead of copyable live commands."""
from pathlib import Path
import json
import re
import subprocess
from tempfile import TemporaryDirectory
import unittest

root = Path(__file__).resolve().parents[1]
project = 'examples/performance/api-load/shop.yaml'


def prose(text):
    """The guide without the shown files, whose comments repeat its commands."""
    return re.sub(r'<!-- file: \S+ -->\n```yaml\n.*?\n```\n', '', text, flags=re.S)


class CorrelationGuide(unittest.TestCase):
    def test_orders_separate_the_offline_plan_and_the_live_trial(self):
        guide = (root / 'site/guides/correlation-sentences.md').read_text()
        section = prose(guide.split('## Write sentences and let compile link the responses')[1])
        example = (root / project).read_text()
        for source in (section, example):
            with self.subTest(source=source[:36]):
                preview, live = source.split(f'miniperf compile {project}')
                self.assertIn(f'miniperf plan {project} --explain', preview)
                for term in ('100 users', '30 decisions', 'charges', 'POST', 'URLs', 'response',
                             'installed agent', 'lock', '.miniperf/results/', 'runtime'):
                    self.assertIn(term, preview)
                self.assertIn('shop.lock.yaml', live.split(f'miniperf run {project} --frozen')[0])
        self.assertIn('miniperf run '+project+' --frozen', section)

    def test_recording_privacy_is_visible_before_probing(self):
        guide = (root / 'site/guides/correlation.md').read_text()
        before = guide.split('node record.mjs')[0]
        self.assertIn('without redaction', before)
        self.assertIn('configured provider', before)
        guide = (root / 'site/guides/correlation-sentences.md').read_text()
        before = prose(guide.split('## Write sentences and let compile link the responses')[1]).split('node examples/')[0]
        for term in ('--save-recordings FILE', 'overwrite', '[redacted]', 'non-JSON',
                     'original bodies', 'provider evidence', 'source control'):
            self.assertIn(term, before)
        index = (root / 'docs/journeys.md').read_text()
        self.assertIn('retain full URLs', index.split('#write-sentences-and-let-compile-link-the-responses')[0])


class LabSecrets(unittest.TestCase):
    def test_sign_in_commands_limit_both_secrets_to_the_reviewed_file(self):
        flow = json.loads((root / 'site/assets/flows/sign-in.json').read_text())
        commands = flow['commands'].splitlines()
        project = 'examples/api/journey/sign-in.yaml'
        self.assertEqual([line for line in commands if line.startswith('miniperf secret set ')],
                         [f'miniperf secret set {key} --for {project}'
                          for key in ('SHOPPER_EMAIL', 'SHOPPER_PASSWORD')])
        self.assertIn(f'miniperf run {project} --frozen', commands)
        # Rebuild the command text without driving the store or using credentials.
        generated = subprocess.check_output([
            'node', '--input-type=module', '-e',
            "import {replayCommands} from './site/record-flows.mjs'; process.stdout.write(replayCommands('sign-in'));"
        ], cwd=root, text=True, timeout=10)
        self.assertEqual(generated, flow['commands'])

    def test_reference_warns_about_the_fallback_outside_a_project(self):
        row = next(line for line in (root / 'site/ref/cli.md').read_text().splitlines()
                   if line.startswith('| `secret set NAME`'))
        self.assertIn('`--for FILE`', row)
        self.assertIn('`miniperf.yaml`', row)
        self.assertIn('If that file is missing, every project gets access', row)

    def test_guide_commands_name_the_project_file(self):
        for guide in (root / 'site/guides').glob('*.md'):
            for line in guide.read_text().splitlines():
                for usage in line.split('miniperf secret set ')[1:]:
                    with self.subTest(guide=guide.name):
                        self.assertIn(' --for ', usage.split('`')[0])


class RecordedUploads(unittest.TestCase):
    def test_recorded_file_needs_a_literal_path_and_reviewed_replay(self):
        guide = (root / 'site/guides/record-browser.md').read_text()
        self.assertNotIn('secret set UPLOAD_FILE_', guide)
        example = next(line for line in guide.splitlines() if line.startswith('- upload:'))
        self.assertIn('files: [demo.txt]', example)
        self.assertIn('miniperf compile recorded.yaml', guide)
        before, _ = guide.split('miniperf run recorded.yaml --frozen --trust-tools --json')
        self.assertIn('recorded.lock.yaml', before)
        self.assertIn('chooser: true', before)
        with TemporaryDirectory() as work:
            def cli(*args):
                return subprocess.run(['node', root / 'dist/cli.js', *args], cwd=work,
                                      capture_output=True, text=True, timeout=15)

            project = Path(work) / 'recorded.yaml'
            (Path(work) / 'demo.txt').write_text('Demo')
            source = 'version: 1\nscenarios:\n  recorded:\n    steps:\n      ' + example + '\n'
            project.write_text(source.replace('demo.txt', '"${secret.UPLOAD_FILE_1}"'))
            rejected = cli('compile', project.name)
            self.assertNotEqual(rejected.returncode, 0)
            self.assertIn('literal project file names', rejected.stderr)

            project.write_text(source)
            compiled = cli('compile', project.name)
            self.assertEqual(compiled.returncode, 0, compiled.stderr)
            self.assertIn('demo.txt', project.with_suffix('.lock.yaml').read_text())
            denied = cli('run', project.name, '--frozen')
            self.assertNotEqual(denied.returncode, 0)
            self.assertIn('--trust-tools', denied.stderr)
