"""Reader for KiCad's XML ("kicadxml") netlist export."""

import xml.etree.ElementTree as ET


def parse_netlist(path):
    tree = ET.parse(path)
    root = tree.getroot()
    result = {'sheets': [], 'components': {}, 'nets': [], 'design': {}}

    design = root.find('design')
    if design is not None:
        for tag in ('source', 'date', 'tool'):
            el = design.find(tag)
            if el is not None and el.text:
                result['design'][tag] = el.text
        for sh in design.findall('sheet'):
            tb = {}
            tbe = sh.find('title_block')
            if tbe is not None:
                for c in tbe:
                    if c.tag == 'comment':
                        if c.get('value'):
                            tb['comment' + c.get('number', '')] = c.get('value')
                    elif c.text:
                        tb[c.tag] = c.text
            result['sheets'].append({
                'number': sh.get('number'), 'name': sh.get('name'),
                'tstamps': sh.get('tstamps'), 'title_block': tb,
            })

    comps = root.find('components')
    if comps is not None:
        for c in comps.findall('comp'):
            ref = c.get('ref')
            fields = {}
            fe = c.find('fields')
            if fe is not None:
                for f in fe.findall('field'):
                    fields[f.get('name')] = f.text or ''
            props = {}
            for p in c.findall('property'):
                props[p.get('name')] = p.get('value', '')
            lib = c.find('libsource')
            sp = c.find('sheetpath')
            entry = {
                'ref': ref,
                'value': (c.findtext('value') or ''),
                'footprint': (c.findtext('footprint') or ''),
                'datasheet': (c.findtext('datasheet') or ''),
                'description': (c.findtext('description') or
                                fields.get('Description', '') or
                                (lib.get('description', '') if lib is not None else '')),
                'fields': fields,
                'props': props,
                'lib': ('%s:%s' % (lib.get('lib'), lib.get('part'))) if lib is not None else '',
                'sheet': sp.get('names') if sp is not None else '',
            }
            result['components'][ref] = entry

    nets = root.find('nets')
    if nets is not None:
        for n in nets.findall('net'):
            nodes = []
            for nd in n.findall('node'):
                nodes.append({
                    'ref': nd.get('ref'), 'pin': nd.get('pin'),
                    'func': nd.get('pinfunction', ''),
                    'type': nd.get('pintype', ''),
                })
            result['nets'].append({
                'name': n.get('name'), 'code': n.get('code'),
                'class': n.get('class', ''), 'nodes': nodes,
            })
    return result
