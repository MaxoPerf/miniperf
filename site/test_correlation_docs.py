"""Keep operational warnings ahead of copyable live commands."""
from pathlib import Path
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
