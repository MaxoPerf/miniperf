import hashlib, tempfile, unittest
from pathlib import Path
from check_hero import hero_problems


class Hero(unittest.TestCase):
    def setUp(self):
        self.d = Path(tempfile.mkdtemp())
        for n in ('hero.gif', 'hero.png', 'hero.mp4', 'hero.webm'):
            (self.d / n).write_bytes(n.encode())
        h = lambda n: hashlib.sha256(n.encode()).hexdigest()
        self.hero = {'gif': h('hero.gif'), 'png': h('hero.png'), 'output': 'VUs 25 COMPLETED'}

    def test_clean(self):
        self.assertEqual(hero_problems(self.hero, self.d), [])

    def test_leak_detected(self):
        self.hero['output'] = 'cwd /home/someone/x'
        self.assertEqual(len(hero_problems(self.hero, self.d)), 1)

    def test_stale_hash_and_missing(self):
        (self.d / 'hero.gif').write_bytes(b'x')
        (self.d / 'hero.webm').unlink()
        self.assertEqual(len(hero_problems(self.hero, self.d)), 2)


if __name__ == '__main__':
    unittest.main()
