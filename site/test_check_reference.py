"""Keep a correct example elsewhere on the page during every mutation."""
import unittest

import markdown

from check_reference import paired_rows, check_option, check_action


HEADER = '| Name | Takes | Purpose |\n| --- | --- | --- |\n'
TYPE = '| <a id="type"></a>`--type` | String | Choose api (default) or browser. |'
TIMEOUT = '| <a id="assertText"></a>`assertText: {css: h1, expected: Books}` (also `assert-text`) | Required selector or named target and `expected` string. Optional `timeout` overrides `browser.timeout` (default `15s`). |'


class ReferenceChecks(unittest.TestCase):
    def verify(self, option=TYPE, action=TIMEOUT, aliases=('-type',), html=None):
        source = (HEADER + option + '\n| Other | String | Choose api (default) or browser. |\n\n'
                  '| Example | Effect |\n| --- | --- |\n' + action +
                  '\n| `assert-text` | `browser.timeout` (default `15s`). |')
        rendered = markdown.markdown(source, extensions=['tables'])
        rows = paired_rows('ref.html', source, rendered if html is None else html(rendered))
        check_option('init', 'type', {'type':'string', 'default':'api'}, aliases, rows['type'])
        check_action('assertText', 'assert-text', ['assert-text','step.assertText','step.assert-text'], rows['assertText'], '15s')

    def test_exact_row_in_both_formats(self):
        self.verify()
        for before, after in [('15s','99s'), ('String','Boolean switch')]:
            with self.subTest(before=before), self.assertRaises(AssertionError):
                self.verify(html=lambda page: page.replace(before, after, 1))

    def test_matched_but_incorrect_rows(self):
        for before, after in [('api (default) or browser', 'api or browser (default)'),
                              ('String', 'Boolean switch'), ('--type', '--types')]:
            with self.subTest(before=before), self.assertRaises(AssertionError):
                self.verify(option=TYPE.replace(before, after))
        for before, after in [('15s','99s'), ('assert-text','assert-value'), ('string','number')]:
            with self.subTest(before=before), self.assertRaises(AssertionError):
                self.verify(action=TIMEOUT.replace(before, after))

    def test_aliases_and_repeatability(self):
        with self.assertRaises(AssertionError):
            self.verify(aliases=('-types',))
        definition = {'type':'string', 'multiple':True, 'short':'o'}
        for name, takes, aliases in [('--output', 'String · repeatable', ['-output','-o']),
                                     ('--output or -o', 'String', ['-output','-o']),
                                     ('--output or -o', 'String · repeatable', ['-output'])]:
            with self.subTest(name=name, takes=takes, aliases=aliases), self.assertRaises(AssertionError):
                check_option('copy', 'output', definition, aliases, (name, takes, 'Choose a destination.'))
