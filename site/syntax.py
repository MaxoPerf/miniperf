"""Static token colors for every code path. Keep the text byte-for-byte copyable."""
from functools import lru_cache
import html
import re
from pygments.lexers import get_lexer_by_name
from pygments.token import Token as T

LANGUAGES = {
    'mjs':'js', 'cjs':'js', 'js':'js', 'ts':'ts', 'py':'python', 'java':'java', 'h':'c', 'sh':'bash',
    'svg':'xml', 'jmx':'xml', 'jtl':'xml', 'patch':'diff', 'json':'json', 'ldjson':'json', 'cast':'json',
    'csv':'csv', 'conf':'nginx', 'txt':'text', 'yaml':'yaml', 'yml':'yaml'
}

@lru_cache(None)
def lexer(lang):
    return get_lexer_by_name(lang, stripnl=False, ensurenl=False)

def tokens(lang,text):
    if lang in ('csv','text'):
        for part in re.split(r'([,|=:\t]|\b\d+(?:\.\d+)?\b)',text):
            yield ('number' if part[:1].isdigit() else 'symbol' if part in ',|=:\t' else 'value'),part
        return
    for kind,value in lexer(lang).get_tokens(text):
        if kind in T.Comment: color='comment'
        elif kind in T.Literal.Number or kind in T.Literal.Scalar and re.fullmatch(r'[-+]?\d+(?:\.\d+)?',value):color='number'
        elif kind in T.Keyword or value.lower() in ('true','false','null','miniperf','npm','npx','node'):color='keyword'
        elif kind in T.Name.Variable or kind in T.Name.Function:color='variable'
        elif kind in T.Name:color='name'
        elif kind in T.Literal:color='value'
        elif kind in T.Operator or kind in T.Punctuation:color='symbol'
        else:color='plain'
        yield color,value

def highlight(body):
    def block(match):
        language=match[1]
        text=html.unescape(match[2])
        parts=list(tokens(language,text))
        if ''.join(value for _,value in parts)!=text:
            raise ValueError(f'Highlighting changed {language} code')
        content=''.join(f'<span class="syn-{color}">{html.escape(value)}</span>' if value.strip() else value for color,value in parts)
        return f'<pre data-language="{language}"><code class="language-{language}">{content}</code></pre>'
    body=re.sub(r'<pre><code class="language-([a-zA-Z0-9_+-]+)">(.*?)</code></pre>',block,body,flags=re.S)
    if re.search(r'<pre(?! data-language=)[ >]',body):
        raise ValueError('Label each fenced code block with its language')
    return body
