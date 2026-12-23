"""Show the YAML file of every documented command on the page of that command."""
import html,json,re,subprocess
from pathlib import Path

root=Path(__file__).resolve().parents[1]
tracked=set(subprocess.check_output(['git','ls-files','examples'],cwd=root,text=True).split('\n'))
moves=json.loads((root/'site/navigation.json').read_text())['moves']

def text(markup):return html.unescape(re.sub(r'<[^>]+>','',markup))

def example(path):
    """The tracked file behind a path in a command, also when the command uses the old folder."""
    path=path.removeprefix('./')
    for old,new in moves.items():
        if path.startswith(old+'/'):path=new+path[len(old):]
    return path if path in tracked and not path.endswith('.lock.yaml') else None

def missing(body):
    """(position, file) for each example a miniperf command names and the page never shows."""
    pres=list(re.finditer(r'<pre\b[^>]*>.*?</pre>',body,re.S))
    shown=[text(m[0]).strip() for m in pres if 'language-yaml' in m[0]]
    found={}
    for m in pres:
        if 'language-yaml' in m[0] or 'language-text' in m[0]:continue
        for line in re.sub(r'\\\n\s*',' ',text(m[0])).split('\n'):
            if not re.search(r'(?:^|[\s/$])miniperf\s',line):continue
            for word in re.findall(r'examples/[\w./-]+\.ya?ml',line):
                path=example(word)
                if path and path not in found and (root/path).read_text().strip() not in shown:found[path]=m.start()
    return [(at,path) for path,at in found.items()]

def show(body):
    for at,path in sorted(missing(body),reverse=True):
        # Put the file above the whole clip or code box, never inside it.
        for opening in ('<figure','<div class="code"','<details'):
            start=body.rfind(opening,0,at)
            closing={'<figure':'</details>','<div class="code"':'</div>','<details':'</details>'}[opening]
            if start>=0 and body.find(closing,start)>at:at=start
        block=(f'<p><code>{html.escape(path)}</code></p><div class="code"><button data-copy="">Copy</button><pre><code class="language-yaml">'
               +html.escape((root/path).read_text().rstrip())+'\n</code></pre></div>')
        body=body[:at]+block+body[at:]
    return body
