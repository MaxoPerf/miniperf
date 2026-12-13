"""Generate slides from the actual YAML and its explanatory article."""
from pathlib import Path
import json,re,sys,textwrap
root=Path(__file__).resolve().parents[1]
notes={}
for file in ('example-notes','extra-notes','monitor-notes'):
    notes.update(json.loads((root/f'site/{file}.json').read_text()))
tours={}
for path,note in notes.items():
    text=(root/path).read_text()
    lines=[line.strip() for line in text.splitlines() if line.strip() and not line.lstrip().startswith('#')]
    first=next((i for i,line in enumerate(lines) if re.search(r'(?:executor|steps|requests|scenarios):',line)),0)
    excerpt='\n'.join(textwrap.shorten(line,width=58,placeholder='…') for line in lines[first:first+4])
    key='example-'+re.sub('[^a-z0-9]+','-',path[9:].lower())
    def first_sentence(value):
        return textwrap.shorten(re.split(r'(?<=\.)\s+',value)[0],width=188,placeholder='…')
    tours[key]=[Path(path).name,['What to test',first_sentence(note['why'])],['Read the YAML',excerpt],['What to verify',first_sentence(note['verify'])]]
Path(sys.argv[1]).write_text(json.dumps(tours))
