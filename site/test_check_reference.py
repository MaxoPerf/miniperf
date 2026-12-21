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


class SchemaChecks(unittest.TestCase):
    def setUp(self):
        field = {'type':'string', 'minLength':1}
        self.schema = {'properties':{'request':{'properties':{'upload':{
            'properties':{'contentType':field, 'content-type':field},
        }}}}, '$defs':{'browser':{'anyOf':[{'type':'string'}, {'properties':{'viewport':{
            'properties':{'width':{'type':'integer', 'exclusiveMinimum':0}}, 'required':['width'],
        }}}]}}}
        self.entries = [
            dict(title=title, aliases=[], href='page#'+title)
            for title in ('request', 'request.upload', 'request.upload.contentType', 'browser.viewport', 'browser.viewport.width')
        ]
        self.entries[2]['aliases'] = ['request.upload.content-type']
        self.source = ('| Field | Type | Requirement |\n| --- | --- | --- |\n'
                       '| <a id="request.upload.contentType"></a>`request.upload.contentType` or `content-type` | string, min length 1 | Optional. Defaults to `application/octet-stream`. |\n'
                       '| <a id="browser.viewport.width"></a>`browser.viewport.width` | integer, greater than 0 | Required in this form. |')

    def check(self, source):
        from check_reference import check_schema_rows
        rows = paired_rows('page', source, markdown.markdown(source, extensions=['tables']))
        check_schema_rows(self.schema, self.entries, {'page#'+key:value for key,value in rows.items()},
                          {'request.upload.contentType':'application/octet-stream'})

    def test_matched_html_and_markdown_drift(self):
        self.check(self.source)
        for before, after in [('string, min length 1','boolean'), ('min length 1','min length 2'),
                              ('content-type','other-type'), ('application/octet-stream','text/plain'),
                              ('integer','string'), ('greater than 0','min 0'), ('Required in this form','Optional')]:
            with self.subTest(before=before), self.assertRaises(AssertionError):
                self.check(self.source.replace(before, after))

    def test_missing_fields_from_either_conditional_branch(self):
        # A step selector can wrap both new forms and the entire previous schema.
        browser = self.schema['$defs']['browser']
        self.schema['$defs']['browser'] = {
            'if': {'properties': {'width': {'const': 1}}},
            'then': {'properties': {'engine': {'type': 'string'}}},
            'else': {'if': {'required': ['viewport']}, 'then': browser,
                     'else': {'properties': {'device': {'type': 'string'}}}},
        }
        for title in ('browser.engine', 'browser.device'):
            self.entries.append(dict(title=title, aliases=[], href='page#'+title))
        self.check(self.source)
        complete = self.entries
        for title in ('browser.engine', 'browser.viewport.width', 'browser.device'):
            with self.subTest(title=title), self.assertRaisesRegex(AssertionError, 'Missing Journey path'):
                self.entries = [e for e in complete if e['title'] != title]
                self.check(self.source)

    def test_nested_alias_must_resolve_to_the_same_definition(self):
        self.entries[2]['aliases'] = []
        self.entries[1]['aliases'] = ['request.upload.content-type']
        with self.assertRaises(AssertionError):
            self.check(self.source)
