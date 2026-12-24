"""Public identities survive project moves and article splits."""
from contextlib import chdir
from pathlib import Path
import unittest

with chdir(Path(__file__).parent):
    from catalog import captures,group_for,headings,moves,public_file,recording,register,remap,split_links,version_targets


class Navigation(unittest.TestCase):
    def test_move_preserves_article_download_outline_and_clip(self):
        old='examples/journey/miniperf.yaml'
        new=remap(old,moves)
        self.assertEqual('examples/api/journey/miniperf.yaml',new)
        for source in (new,old):
            self.assertEqual('examples-journey-miniperf-yaml.html',public_file(source))
            self.assertEqual('data',group_for(source))
            self.assertEqual('example-journey-miniperf-yaml',recording(source))
            self.assertIn(recording(source),captures)
        body,outline=headings('<h2>Read the test</h2><h2 id="stable">Check</h2>')
        self.assertIn('id="section-1"',body)
        self.assertEqual(2,body.count('tabindex="-1"'))
        self.assertEqual(['section-1','stable'],[row['anchor'] for row in outline])

    def test_split_links_to_exact_section_and_rejects_stale_destinations(self):
        articles={'original.html':dict(body='',plain=''),'guide.html':dict(body='<h2 id="new">New</h2>')}
        split_links({'original':{'old':'guide.html#new'}},articles)
        self.assertIn('id="old"><a href="guide.html#new" data-moved',articles['original.html']['body'])
        self.assertIn('](guide.html#new)',articles['original.html']['plain'])
        for target in ['missing.html','guide.html#missing']:
            with self.assertRaisesRegex(ValueError,'Stale split'):
                split_links({'original':{'old':target}},articles)

    def test_both_sources_named_on_collision(self):
        index={}
        register(index,'guide.selectors','first.md')
        with self.assertRaisesRegex(ValueError,'first.md and second.md'):
            register(index,'guide.selectors','second.md')

    def test_published_versions_only(self):
        path='library/guide-start.html'
        self.assertEqual(1,len(version_targets('1',path,[])))
        archives=[dict(version='0',root='archive/',paths=[path])]
        self.assertEqual('archive/'+path,version_targets('1',path,archives)[1]['href'])
        home=version_targets('1','new.html',archives)[1]
        self.assertTrue(home['home'])
        self.assertEqual('archive/docs.html',home['href'])
