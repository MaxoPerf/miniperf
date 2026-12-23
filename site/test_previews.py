import unittest
from pathlib import Path
import previews

NAME='examples/api/first-run/books.yaml'
RUN=f'<h2>Run</h2><div class="code"><button>Copy</button><pre><code class="language-bash">miniperf run {NAME}</code></pre></div>'

class Previews(unittest.TestCase):
    def test_adds_the_file_above_its_command_once(self):
        self.assertEqual([name for _,name in previews.missing(RUN)],[NAME])
        shown=previews.show(RUN)
        self.assertLess(shown.index('language-yaml'),shown.index('miniperf run'))
        self.assertIn('</h2><p>',shown)
        self.assertEqual(previews.missing(shown),[])
        self.assertEqual(previews.show(shown),shown)
    def test_old_folder_and_own_files(self):
        self.assertEqual(previews.example('examples/hero/checkout-ai.yaml'),'examples/starter/hero/checkout-ai.yaml')
        self.assertEqual(previews.missing(RUN.replace(NAME,'shop.yaml')),[])

if __name__=='__main__':unittest.main()
