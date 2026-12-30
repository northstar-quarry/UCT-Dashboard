"""pytest plugin: loads ONE module of the project with one piece of its code replaced, in memory. No file is changed."""
import importlib.machinery as m, json, os
_spec = json.loads(os.environ['MUT']); _target = os.path.normcase(os.path.abspath(_spec['file'])); _get = m.SourceFileLoader.get_code
def get_code(self, fullname):
    path = self.get_filename(fullname)
    if os.path.normcase(os.path.abspath(path)) != _target: return _get(self, fullname)
    src = open(path, encoding='utf8', newline='').read().replace('\r\n', '\n')
    for old, new in _spec['swap']:
        if src.count(old) != 1: raise SystemExit(f'NOT FOUND ONCE ({src.count(old)}): {old[:90]}')
        src = src.replace(old, new)
    open(_spec['mark'], 'a', encoding='utf8').write('MUTATED\n'); return compile(src, path, 'exec')
m.SourceFileLoader.get_code = get_code
