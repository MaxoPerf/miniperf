"""Keep operational warnings ahead of copyable live commands."""
from pathlib import Path
import json
import subprocess
import unittest

root = Path(__file__).resolve().parents[1]
project = 'examples/performance/api-load/shop.yaml'


class CorrelationGuide(unittest.TestCase):
    def test_orders_separate_the_offline_plan_and_the_live_trial(self):
        guide = (root / 'site/guides/correlation.md').read_text()
        section = guide.split('## Write sentences and let compile link the responses')[1]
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
        before = guide.split('## Write sentences and let compile link the responses')[1].split('node examples/')[0]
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
