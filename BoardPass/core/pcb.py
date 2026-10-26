"""Board extraction through KiCad's pcbnew (SWIG) API.

Derived from InteractiveHtmlBom's pcbnew parser, extended to export every
enabled layer (inner copper, mask, paste, fab, courtyard, user layers), vias
with their layer spans, per-layer zones and per-net statistics.
"""

import math
import os
import re

import pcbnew

from .sexpr import children, parse, value

if not hasattr(pcbnew.SwigPyIterator, 'next'):
    setattr(pcbnew.SwigPyIterator, 'next', lambda o: next(o))

KICAD_MAJOR = 5
try:
    KICAD_MAJOR = int(pcbnew.Version().split('.')[0])
except Exception:
    pass

LAYER_STYLE = {
    # canonical KiCad name: (display name, color, group)
    'F.Cu': ('Top Layer', '#FF0000', 'Copper'),
    'B.Cu': ('Bottom Layer', '#0000FF', 'Copper'),
    'F.Mask': ('Top Solder', '#800080', 'Solder Mask'),
    'B.Mask': ('Bottom Solder', '#FF00FF', 'Solder Mask'),
    'F.Paste': ('Top Paste', '#808080', 'Paste Mask'),
    'B.Paste': ('Bottom Paste', '#800000', 'Paste Mask'),
    'F.Silkscreen': ('Top Overlay', '#FFFF00', 'Silkscreen'),
    'B.Silkscreen': ('Bottom Overlay', '#808000', 'Silkscreen'),
    'Edge.Cuts': ('Board Outline', '#FF00FF', 'Mechanical'),
    'F.Fab': ('Top Assembly', '#FF8C00', 'Mechanical'),
    'B.Fab': ('Bottom Assembly', '#C06000', 'Mechanical'),
    'F.Courtyard': ('Top Courtyard', '#00C0C0', 'Mechanical'),
    'B.Courtyard': ('Bottom Courtyard', '#008080', 'Mechanical'),
    'User.Drawings': ('Drawings', '#C8C8C8', 'Mechanical'),
    'User.Comments': ('Comments', '#5A78FF', 'Mechanical'),
    'User.Eco1': ('Eco1', '#00B450', 'Mechanical'),
    'User.Eco2': ('Eco2', '#B4B400', 'Mechanical'),
    'Margin': ('Keep-Out Layer', '#FF00FF', 'Other'),
    'F.Adhesive': ('Top Glue', '#8C3CC8', 'Other'),
    'B.Adhesive': ('Bottom Glue', '#3C8CC8', 'Other'),
}
MID_LAYER_COLORS = ['#BC8E00', '#70DBFA', '#00CC66', '#9966FF', '#00FFFF',
                    '#800080', '#FF00FF', '#808000', '#FFFF00', '#808080',
                    '#FFFFFF', '#800000', '#008080', '#00FF00', '#008000']
USER_LAYER_COLORS = ['#FF00FF', '#B0B0FF', '#FFB0B0', '#B0FFB0', '#FFD080',
                     '#80D0FF', '#D080FF', '#80FFD0', '#FF80B0']


def r4(v):
    return round(v, 4)


def mm(v):
    return round(v * 1e-6, 4)


def pt(p):
    return [mm(p.x), mm(p.y)]


def angle_deg(a):
    if isinstance(a, (int, float)):
        return a * 0.1
    return a.AsDegrees()


def path_from_lines(lines):
    out = []
    for line in lines:
        out.append('M%s %s' % (r4(line[0][0]), r4(line[0][1])))
        for p in line[1:]:
            out.append('L%s %s' % (r4(p[0]), r4(p[1])))
    return ''.join(out)


class BoardExtractor(object):
    def __init__(self, board, logger=None, variant=''):
        self.board = board
        self.log = logger
        # The caller settles the variant (see generate()). Only KiCad 10 has variants.
        self.variant = variant if (variant and hasattr(board, 'HasVariant')) else ''
        self.footprints = list(board.GetFootprints())
        self.net_index = {}
        self.nets = []
        self._net('')

    # ---- helpers ---------------------------------------------------------
    def _net(self, name):
        if name not in self.net_index:
            self.net_index[name] = len(self.nets)
            self.nets.append(name)
        return self.net_index[name]

    def layer_key(self, layer_id):
        return pcbnew.BOARD.GetStandardLayerName(layer_id) \
            if hasattr(pcbnew.BOARD, 'GetStandardLayerName') \
            else self.board.GetLayerName(layer_id)

    def poly_set(self, poly):
        result = []
        for i in range(poly.OutlineCount()):
            result.append(self.line_chain(poly.Outline(i)))
            for j in range(poly.HoleCount(i)):
                result.append(self.line_chain(poly.Hole(i, j)))
        return result

    @staticmethod
    def line_chain(chain):
        return [[mm(chain.CPoint(i).x), mm(chain.CPoint(i).y)]
                for i in range(chain.PointCount())]

    # ---- layers ----------------------------------------------------------
    def layers(self):
        out = []
        b = self.board
        enabled = list(b.GetEnabledLayers().Seq())
        copper = [l for l in enabled if pcbnew.IsCopperLayer(l)]
        # KiCad orders copper F.Cu, In1..InN, B.Cu by stack position
        copper_sorted = sorted(copper, key=lambda l: (
            0 if l == pcbnew.F_Cu else 2 if l == pcbnew.B_Cu else 1,
            self.layer_key(l)))
        inner = [l for l in copper_sorted if l not in (pcbnew.F_Cu, pcbnew.B_Cu)]
        inner.sort(key=lambda l: int(''.join(c for c in self.layer_key(l) if c.isdigit()) or 0))
        copper_sorted = [pcbnew.F_Cu] + inner + [pcbnew.B_Cu]
        self.copper_order = [self.layer_key(l) for l in copper_sorted if l in copper]
        user_i = 0
        for l in enabled:
            key = self.layer_key(l)
            if pcbnew.IsCopperLayer(l):
                if l in inner:
                    i = inner.index(l)
                    style = ('Mid-Layer %d' % (i + 1),
                             MID_LAYER_COLORS[i % len(MID_LAYER_COLORS)], 'Copper')
                else:
                    style = LAYER_STYLE[key]
                kind = 'copper'
            elif key in LAYER_STYLE:
                style = LAYER_STYLE[key]
                kind = 'mech' if style[2] == 'Mechanical' else 'other'
                if 'Mask' in key:
                    kind = 'mask'
                elif 'Paste' in key:
                    kind = 'paste'
                elif 'Silk' in key:
                    kind = 'silk'
            else:
                style = ('Mechanical %d' % (user_i + 2),
                         USER_LAYER_COLORS[user_i % len(USER_LAYER_COLORS)],
                         'Mechanical')
                user_i += 1
                kind = 'mech'
            out.append({
                'key': key, 'id': l, 'name': style[0], 'kicad': b.GetLayerName(l),
                'color': style[1], 'group': style[2], 'kind': kind,
                'side': 'F' if key.startswith('F.') else 'B' if key.startswith('B.') else '',
            })
        self.layer_info = {d['key']: d for d in out}
        return out

    # ---- graphics ---------------------------------------------------------
    @staticmethod
    def is_filled(d):
        # KiCad 10 dropped IsFilled() in favour of IsAnyFill()/IsSolidFill()
        for name in ('IsAnyFill', 'IsFilled', 'IsSolidFill'):
            fn = getattr(d, name, None)
            if fn:
                try:
                    return bool(fn())
                except Exception:
                    pass
        return False

    def copper_shape(self, d):
        """Board-level copper graphic with a net, exported as a pour so it's selectable."""
        if d.GetClass() != 'PCB_SHAPE' or not pcbnew.IsCopperLayer(d.GetLayer()):
            return None
        if not hasattr(d, 'GetNetCode') or d.GetNetCode() <= 0:
            return None
        ps = pcbnew.SHAPE_POLY_SET()
        try:
            err = self.board.GetDesignSettings().m_MaxError
            d.TransformShapeToPolygon(ps, d.GetLayer(), 0, err, pcbnew.ERROR_INSIDE)
            ps.Simplify()
        except Exception:
            return None
        polys = self.poly_set(ps)
        if not polys:
            return None
        return {'l': self.layer_key(d.GetLayer()), 'n': self._net(d.GetNetname()),
                'p': polys, 'name': '', 'g': 1}

    def shape(self, d):
        shape_type = d.GetShape()
        width = mm(d.GetWidth())
        filled = self.is_filled(d)
        if shape_type == pcbnew.S_SEGMENT:
            return {'t': 'seg', 's': pt(d.GetStart()), 'e': pt(d.GetEnd()), 'w': width}
        if shape_type == pcbnew.S_RECT:
            corners = [pt(c) for c in d.GetRectCorners()] if hasattr(d, 'GetRectCorners') else None
            if corners is None:
                s, e = pt(d.GetStart()), pt(d.GetEnd())
                corners = [s, [e[0], s[1]], e, [s[0], e[1]]]
            return {'t': 'poly', 'p': [corners], 'w': width, 'f': 1 if filled else 0}
        if shape_type == pcbnew.S_CIRCLE:
            return {'t': 'circle', 'c': pt(d.GetStart()), 'r': mm(d.GetRadius()),
                    'w': width, 'f': 1 if filled else 0}
        if shape_type == pcbnew.S_ARC:
            a1 = angle_deg(d.GetArcAngleStart())
            a2 = a1 + angle_deg(d.GetArcAngle())
            if a2 < a1:
                a1, a2 = a2, a1
            return {'t': 'arc', 'c': pt(d.GetCenter()), 'r': mm(d.GetRadius()),
                    'a1': round(a1, 3), 'a2': round(a2, 3), 'w': width}
        if shape_type == pcbnew.S_POLYGON:
            polys = self.poly_set(d.GetPolyShape())
            return {'t': 'poly', 'p': polys, 'w': width, 'f': 1 if filled else 0}
        if shape_type == pcbnew.S_CURVE:
            return {'t': 'curve', 's': pt(d.GetStart()), 'c1': pt(d.GetBezierC1()),
                    'c2': pt(d.GetBezierC2()), 'e': pt(d.GetEnd()), 'w': width}
        return None

    def text(self, d):
        if hasattr(d, 'IsVisible') and not d.IsVisible():
            return None
        if (hasattr(d, 'IsKnockout') and d.IsKnockout()
                and hasattr(d, 'GetEffectiveShape')):
            shp = d.GetEffectiveShape()
            if shp and shp.Type() == pcbnew.SH_POLY_SET:
                return {'t': 'poly', 'p': self.poly_set(shp.Cast()), 'f': 1, 'w': 0}
        thickness = mm(d.GetTextThickness()) if hasattr(d, 'GetTextThickness') else 0.15
        if hasattr(d, 'TransformToSegmentList'):
            segs = [[mm(p.x), mm(p.y)] for p in d.TransformToSegmentList()]
            lines = []
            for i in range(0, len(segs) - 1, 2):
                if i == 0 or segs[i - 1] != segs[i]:
                    lines.append([segs[i]])
                lines[-1].append(segs[i + 1])
            if lines:
                return {'t': 'text', 'path': path_from_lines(lines), 'w': thickness}
        if hasattr(d, 'GetEffectiveTextShape'):
            try:
                shape = d.GetEffectiveTextShape(False)
            except Exception:
                shape = None
            if shape:
                segments, polygons = [], []
                for s in shape.GetSubshapes():
                    if s.Type() == pcbnew.SH_LINE_CHAIN:
                        polygons.append(self.line_chain(s))
                    elif s.Type() == pcbnew.SH_SEGMENT:
                        seg = s.GetSeg() if hasattr(s, 'GetSeg') else s.Cast().GetSeg()
                        segments.append([[mm(seg.A.x), mm(seg.A.y)], [mm(seg.B.x), mm(seg.B.y)]])
                if segments:
                    return {'t': 'text', 'path': path_from_lines(segments), 'w': thickness}
                if polygons:
                    return {'t': 'poly', 'p': polygons, 'f': 1, 'w': 0}
        return None

    def drawing(self, d):
        cls = d.GetClass()
        out = []
        if cls in ('PCB_SHAPE', 'FP_SHAPE', 'DRAWSEGMENT', 'MGRAPHIC'):
            s = self.shape(d)
            if s:
                out.append(s)
        elif cls in ('PCB_TEXT', 'FP_TEXT', 'PCB_FIELD', 'PTEXT', 'MTEXT'):
            s = self.text(d)
            if s:
                out.append(s)
        elif cls == 'PCB_TEXTBOX':
            if hasattr(d, 'IsBorderEnabled') and d.IsBorderEnabled():
                s = self.shape(d)
                if s:
                    out.append(s)
            s = self.text(d)
            if s:
                out.append(s)
        elif cls.startswith('PCB_DIM'):
            segs, circles = [], []
            for s in d.GetShapes():
                s = s.Cast()
                if s.Type() == pcbnew.SH_SEGMENT:
                    seg = s.GetSeg()
                    segs.append([[mm(seg.A.x), mm(seg.A.y)], [mm(seg.B.x), mm(seg.B.y)]])
                elif s.Type() == pcbnew.SH_CIRCLE:
                    out.append({'t': 'circle', 'c': pt(s.GetCenter()),
                                'r': mm(s.GetRadius()), 'w': mm(d.GetLineThickness()), 'f': 0})
            if segs:
                out.append({'t': 'text', 'path': path_from_lines(segs),
                            'w': mm(d.GetLineThickness())})
            if hasattr(d, 'Text'):
                s = self.text(d.Text())
            else:
                s = self.text(d)
            if s:
                out.append(s)
        elif cls in ('PCB_BARCODE', 'BARCODE') and hasattr(d, 'GetPolyShape'):
            out.append({'t': 'poly', 'p': self.poly_set(d.GetPolyShape()), 'f': 1, 'w': 0})
        return out

    # ---- pads -----------------------------------------------------------
    @staticmethod
    def _is_th(pad):
        return pad.GetAttribute() in (pcbnew.PAD_ATTRIB_PTH, pcbnew.PAD_ATTRIB_NPTH)

    def pad_shape(self, pad, layer):
        def call(fn, *args):
            try:
                return fn(layer, *args)
            except TypeError:
                return fn(*args)
        lookup = {
            pcbnew.PAD_SHAPE_RECT: 'rect', pcbnew.PAD_SHAPE_OVAL: 'oval',
            pcbnew.PAD_SHAPE_CIRCLE: 'circle',
            pcbnew.PAD_SHAPE_TRAPEZOID: 'custom',
            pcbnew.PAD_SHAPE_ROUNDRECT: 'roundrect',
            pcbnew.PAD_SHAPE_CUSTOM: 'custom',
            pcbnew.PAD_SHAPE_CHAMFERED_RECT: 'chamfrect',
        }
        raw = call(pad.GetShape)
        shape = lookup.get(raw, 'rect')
        size = [mm(v) for v in (call(pad.GetSize).x, call(pad.GetSize).y)]
        d = {'shape': shape, 'size': size}
        if raw == pcbnew.PAD_SHAPE_CUSTOM:
            ps = pcbnew.SHAPE_POLY_SET()
            try:
                pad.MergePrimitivesAsPolygon(layer, ps)
            except TypeError:
                pad.MergePrimitivesAsPolygon(ps)
            d['polys'] = self.poly_set(ps)
        elif raw == pcbnew.PAD_SHAPE_TRAPEZOID:
            delta = call(pad.GetDelta)
            dx, dy = mm(delta.x), mm(delta.y)
            w, h = size
            d['polys'] = [[
                [w / 2 + dy / 2, h / 2 - dx / 2], [-w / 2 - dy / 2, h / 2 + dx / 2],
                [-w / 2 + dy / 2, -h / 2 - dx / 2], [w / 2 - dy / 2, -h / 2 + dx / 2]]]
        if shape in ('roundrect', 'chamfrect'):
            d['radius'] = mm(call(pad.GetRoundRectCornerRadius))
        if shape == 'chamfrect':
            d['chamfpos'] = call(pad.GetChamferPositions)
            d['chamfratio'] = call(pad.GetChamferRectRatio)
        if hasattr(pad, 'GetOffset'):
            off = call(pad.GetOffset)
            if off.x or off.y:
                d['offset'] = [mm(off.x), mm(off.y)]
        return d

    def pad(self, p, fp_index):
        layer_ids = list(p.GetLayerSet().Seq())
        copper = [self.layer_key(l) for l in layer_ids if pcbnew.IsCopperLayer(l)]
        copper = [k for k in self.copper_order if k in copper]
        th = self._is_th(p)
        if th and p.GetAttribute() == pcbnew.PAD_ATTRIB_PTH:
            copper = [k for k in self.copper_order
                      if not hasattr(p, 'FlashLayer') or
                      p.FlashLayer(self._layer_id(k))] or copper
        other = [self.layer_key(l) for l in layer_ids if not pcbnew.IsCopperLayer(l)]
        base_layer = layer_ids[0] if layer_ids else pcbnew.F_Cu
        if copper:
            base_layer = self._layer_id(copper[0])
        d = {
            'fp': fp_index,
            'num': p.GetNumber() if hasattr(p, 'GetNumber') else p.GetPadName(),
            'pos': pt(p.GetPosition()),
            'angle': round(angle_deg(p.GetOrientation()), 3),
            'layers': copper,
            'other': [k for k in other if k in self.layer_info],
            'type': 'npth' if p.GetAttribute() == pcbnew.PAD_ATTRIB_NPTH else
                    'th' if th else 'smd',
            'net': self._net(p.GetNetname()),
        }
        d.update(self.pad_shape(p, base_layer))
        # per-layer shapes for complex padstacks
        if hasattr(p, 'Padstack'):
            ps = p.Padstack()
            if ps.Mode() != ps.MODE_NORMAL and copper:
                per = {}
                for k in copper:
                    per[k] = self.pad_shape(p, self._layer_id(k))
                d['per_layer'] = per
        if th:
            ds = p.GetDrillSize()
            d['drill'] = {
                'shape': 'oblong' if p.GetDrillShape() == pcbnew.PAD_DRILL_SHAPE_OBLONG else 'circle',
                'size': [mm(ds.x), mm(ds.y)],
            }
        if hasattr(p, 'GetPinFunction') and p.GetPinFunction():
            d['func'] = p.GetPinFunction()
        if hasattr(p, 'GetPinType') and p.GetPinType():
            d['ptype'] = p.GetPinType()
        return d

    def _layer_id(self, key):
        return self.layer_info[key]['id']

    # ---- footprints -----------------------------------------------------------
    def footprint_bbox(self, f):
        f_copy = pcbnew.FOOTPRINT(f)
        # The copy inherits the original's group. KiCad 9 asserts (and aborts outside
        # the editor) when an item still in a group is destroyed.
        try:
            f_copy.SetParentGroup(None)
        except Exception:
            pass
        try:
            f_copy.SetOrientation(0)
        except TypeError:
            f_copy.SetOrientation(pcbnew.EDA_ANGLE(0, pcbnew.DEGREES_T))
        pos = f_copy.GetPosition()
        pos.x = pos.y = 0
        f_copy.SetPosition(pos)
        try:
            rect = f_copy.GetBoundingBox(False, False)
        except TypeError:
            rect = f_copy.GetBoundingBox(False)
        return {
            'pos': pt(f.GetPosition()),
            'relpos': pt(rect.GetPosition()),
            'size': pt(rect.GetSize()),
            'angle': round(angle_deg(f.GetOrientation()), 3),
        }

    def extract(self):
        b = self.board
        layers = self.layers()
        drawings = {l['key']: [] for l in layers}

        def add_drawing(item, fp_index=None, kind=None):
            key = self.layer_key(item.GetLayer())
            if key not in drawings:
                return
            for s in self.drawing(item):
                if fp_index is not None:
                    s['fp'] = fp_index
                if kind:
                    s['k'] = kind
                drawings[key].append(s)

        copper_shapes = []
        for d in b.GetDrawings():
            cs = self.copper_shape(d)
            if cs:
                copper_shapes.append(cs)
            else:
                add_drawing(d)

        footprints = []
        pads = []
        for i, f in enumerate(self.footprints):
            fields = f.GetFieldsShownText() if hasattr(f, 'GetFieldsShownText') else {}
            fields = {str(k): str(v) for k, v in dict(fields).items()}
            value, dnp = f.GetValue(), bool(f.IsDNP()) if hasattr(f, 'IsDNP') else False
            if self.variant:
                try:
                    dnp = bool(f.GetDNPForVariant(self.variant))
                    value = f.GetFieldValueForVariant(self.variant, 'Value') or value
                    for k in list(fields):
                        fields[k] = f.GetFieldValueForVariant(self.variant, k) or fields[k]
                except Exception:
                    pass
            ref_field, val_field = f.Reference(), f.Value()
            add_drawing(ref_field, i, 'ref')
            add_drawing(val_field, i, 'val')
            if hasattr(f, 'GetFields'):
                for fld in f.GetFields():
                    if fld.IsReference() or fld.IsValue():
                        continue
                    add_drawing(fld, i)
            for g in f.GraphicalItems():
                add_drawing(g, i)
            pad_ids = []
            for p in f.Pads():
                pad_ids.append(len(pads))
                pads.append(self.pad(p, i))
            attrs = f.GetAttributes()
            crtyd = []
            if hasattr(f, 'GetCourtyard'):
                layer = pcbnew.F_CrtYd if f.GetLayer() == pcbnew.F_Cu else pcbnew.B_CrtYd
                try:
                    crtyd = self.poly_set(f.GetCourtyard(layer))
                except Exception:
                    crtyd = []
            try:
                fpid = f.GetFPIDAsString()
            except Exception:
                fpid = str(f.GetFPID().GetLibItemName())
            footprints.append({
                'ref': f.GetReference(),
                'val': value,
                'fpid': fpid,
                'side': 'B' if f.GetLayer() == pcbnew.B_Cu else 'F',
                'pos': pt(f.GetPosition()),
                'angle': round(angle_deg(f.GetOrientation()), 3),
                'bbox': self.footprint_bbox(f),
                'crtyd': crtyd,
                'pads': pad_ids,
                'fields': fields,
                'smd': bool(attrs & pcbnew.FP_SMD),
                'th': bool(attrs & pcbnew.FP_THROUGH_HOLE),
                'dnp': dnp,
                'nobom': bool(attrs & pcbnew.FP_EXCLUDE_FROM_BOM),
                'path': f.GetPath().AsString() if hasattr(f, 'GetPath') else '',
                'sheet': f.GetSheetname() if hasattr(f, 'GetSheetname') else '',
            })

        tracks, vias = [], []
        for t in b.GetTracks():
            cls = t.GetClass()
            n = self._net(t.GetNetname())
            if cls in ('PCB_VIA', 'VIA'):
                try:
                    width = t.GetWidth(pcbnew.F_Cu)
                except TypeError:
                    width = t.GetWidth()
                top, bot = t.TopLayer(), t.BottomLayer()
                span = []
                inside = False
                for k in self.copper_order:
                    lid = self._layer_id(k)
                    if lid == top:
                        inside = True
                    if inside:
                        span.append(k)
                    if lid == bot:
                        break
                vias.append({'p': pt(t.GetPosition()), 'd': mm(width),
                             'dr': mm(t.GetDrillValue()), 'l': span or
                             [self.layer_key(top), self.layer_key(bot)], 'n': n})
                continue
            key = self.layer_key(t.GetLayer())
            if cls in ('PCB_ARC', 'ARC'):
                a1 = angle_deg(t.GetArcAngleStart())
                a2 = a1 + angle_deg(t.GetAngle() if hasattr(t, 'GetAngle') else t.GetArcAngle())
                if a2 < a1:
                    a1, a2 = a2, a1
                r = mm(t.GetRadius())
                tracks.append({'l': key, 'c': pt(t.GetCenter()), 'r': r,
                               'a1': round(a1, 3), 'a2': round(a2, 3),
                               's': pt(t.GetStart()), 'e': pt(t.GetEnd()),
                               'w': mm(t.GetWidth()), 'n': n,
                               'len': r4(r * math.radians(a2 - a1))})
            else:
                s, e = pt(t.GetStart()), pt(t.GetEnd())
                tracks.append({'l': key, 's': s, 'e': e, 'w': mm(t.GetWidth()),
                               'n': n, 'len': r4(math.hypot(e[0] - s[0], e[1] - s[1]))})

        zones = []
        for z in b.Zones():
            if hasattr(z, 'GetIsRuleArea') and z.GetIsRuleArea():
                continue
            if not z.IsFilled():
                continue
            n = self._net(z.GetNetname())
            for lid in z.GetLayerSet().Seq():
                if not pcbnew.IsCopperLayer(lid):
                    continue
                try:
                    ps = z.GetFilledPolysList(lid)
                except TypeError:
                    ps = z.GetFilledPolysList()
                polys = self.poly_set(ps)
                if polys:
                    zones.append({'l': self.layer_key(lid), 'n': n, 'p': polys,
                                  'name': z.GetZoneName() if hasattr(z, 'GetZoneName') else ''})
        zones.extend(copper_shapes)

        outline_ps = pcbnew.SHAPE_POLY_SET()
        try:
            ok = b.GetBoardPolygonOutlines(outline_ps, True)
        except TypeError:
            ok = b.GetBoardPolygonOutlines(outline_ps)
        outline = []
        if ok:
            for i in range(outline_ps.OutlineCount()):
                outline.append({
                    'outer': self.line_chain(outline_ps.Outline(i)),
                    'holes': [self.line_chain(outline_ps.Hole(i, j))
                              for j in range(outline_ps.HoleCount(i))],
                })
        bb = b.GetBoardEdgesBoundingBox()
        if bb.GetWidth() == 0:
            bb = b.ComputeBoundingBox(False) if hasattr(b, 'ComputeBoundingBox') else b.GetBoundingBox()
        bbox = [mm(bb.GetX()), mm(bb.GetY()), mm(bb.GetRight()), mm(bb.GetBottom())]

        # make sure every board net is listed
        netinfo = b.GetNetInfo()
        for name in sorted(str(n) for n in netinfo.NetsByName().asdict().keys()):
            self._net(name)

        net_stats = self.net_stats(tracks, vias, pads, zones)
        netclasses = {}
        try:
            for name, n in netinfo.NetsByName().asdict().items():
                nc = n.GetNetClassName() if hasattr(n, 'GetNetClassName') else ''
                if nc:
                    netclasses[str(name)] = str(nc)
        except Exception:
            pass

        ds = b.GetDesignSettings()
        thickness = mm(ds.GetBoardThickness())
        return {
            'layers': layers,
            'copper': self.copper_order,
            'bbox': bbox,
            'outline': outline,
            'thickness': thickness,
            'stack': parse_stackup(self.board.GetFileName(), self.copper_order, thickness,
                                   set(self.layer_info)),
            'drawings': drawings,
            'footprints': footprints,
            'pads': pads,
            'tracks': tracks,
            'vias': vias,
            'zones': zones,
            'nets': self.nets,
            'netclasses': netclasses,
            'net_stats': net_stats,
        }

    def net_stats(self, tracks, vias, pads, zones):
        stats = {}

        def s(n):
            if n not in stats:
                stats[n] = {'layers': set(), 'len': 0.0, 'vias': 0, 'pads': 0, 'tracks': 0}
            return stats[n]
        for t in tracks:
            st = s(t['n'])
            st['layers'].add(t['l'])
            st['len'] += t['len']
            st['tracks'] += 1
        for v in vias:
            st = s(v['n'])
            st['vias'] += 1
            st['layers'].update(v['l'])
        for p in pads:
            st = s(p['net'])
            st['pads'] += 1
            st['layers'].update(p['layers'])
        for z in zones:
            s(z['n'])['layers'].add(z['l'])
        order = {k: i for i, k in enumerate(self.copper_order)}
        return {str(n): {'layers': sorted(v['layers'], key=lambda k: order.get(k, 99)),
                         'len': r4(v['len']), 'vias': v['vias'], 'pads': v['pads'],
                         'tracks': v['tracks']}
                for n, v in stats.items() if n != 0}


_FINISH = {
    'none': ('#b87333', 0.55),
    'hasl': ('#d5d5d5', 0.4),
    'enig': ('#d4af37', 0.3),
    'enepig': ('#d4af37', 0.3),
    'immersion gold': ('#d4af37', 0.3),
    'immersion silver': ('#e6e6e6', 0.28),
    'immersion tin': ('#c8c8c8', 0.35),
    'osp': ('#b87333', 0.5),
}
_NAMED_COLORS = {
    'green': '#143824', 'red': '#8c1a1a', 'blue': '#1a3c8c', 'black': '#141414',
    'white': '#f4f1e8', 'yellow': '#e6d36a', 'purple': '#5a2a6a',
}


def _css_color(text):
    if not text:
        return ''
    text = str(text).strip()
    if text.startswith('#') and len(text) >= 7:
        return text[:7]
    m = re.match(r'rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)', text)
    if m:
        return '#%02x%02x%02x' % tuple(max(0, min(255, int(float(v)))) for v in m.groups())
    return _NAMED_COLORS.get(text.lower(), '')


def parse_stackup(pcb_path, copper_order, thickness, known_layers):
    """Copper heights (mm, Y up from the board bottom) plus mask/silk/finish."""
    finish_name = 'None'
    items = []
    try:
        with open(pcb_path, 'r', encoding='utf-8') as f:
            head = f.read(250000)
        i = head.find('(stackup')
        if i >= 0:
            depth = 0
            end = i
            for j, ch in enumerate(head[i:], i):
                if ch == '(':
                    depth += 1
                elif ch == ')':
                    depth -= 1
                    if depth == 0:
                        end = j + 1
                        break
            tree = parse(head[i:end])
            finish_name = value(tree, 'copper_finish', 'None') or 'None'
            for layer in children(tree, 'layer'):
                items.append((layer[1], float(value(layer, 'thickness', 0) or 0),
                              value(layer, 'color', '') or ''))
    except Exception:
        items = []

    def canon(name):
        if name in known_layers:
            return name
        alt = name.replace('.SilkS', '.Silkscreen')
        return alt if alt in known_layers else name

    mask, silk = '#143824', '#f4f1e8'
    heights = {}
    y = thickness or 1.6
    for name, thick, color in items:
        key = canon(name)
        css = _css_color(color)
        if css and 'Mask' in name:
            mask = css
        if css and 'Silk' in name:
            silk = css
        top = y
        y -= thick
        if key in copper_order:
            heights[key] = {'y': round((top + y) / 2, 4), 't': round(thick or 0.035, 4)}
    if len(heights) < len(copper_order):
        span = thickness or 1.6
        n = max(1, len(copper_order) - 1)
        for i, key in enumerate(copper_order):
            heights.setdefault(key, {'y': round(span * (1 - i / n), 4), 't': 0.035})
    finish = _FINISH.get(str(finish_name).lower(), _FINISH['none'])
    return {
        'mask': mask, 'maskRough': 0.85, 'silk': silk,
        'finish': finish_name, 'finishColor': finish[0], 'finishRough': finish[1],
        'layers': heights,
    }


def board_metadata(board, pcb_path):
    tb = board.GetTitleBlock()
    meta = {
        'title': tb.GetTitle(), 'revision': tb.GetRevision(),
        'company': tb.GetCompany(), 'date': tb.GetDate(),
    }
    if hasattr(board, 'GetProject') and hasattr(pcbnew, 'ExpandTextVars'):
        project = board.GetProject()
        for k in list(meta):
            try:
                meta[k] = pcbnew.ExpandTextVars(meta[k], project)
            except Exception:
                pass
    meta['project'] = os.path.splitext(os.path.basename(pcb_path))[0]
    if not meta['title']:
        meta['title'] = meta['project']
    return meta
