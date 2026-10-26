"""Settings dialog shown before generating the viewer."""

import os
import types

import wx

from .core import board_info
from .core.config import Config, NAME_FORMAT_HINT
from .core.generator import LOGO_MAX_BYTES, open_file, process_name, reveal_file
from .core.kicad_cli import model_env

GRAY = wx.Colour(110, 110, 110)


def _mb(n):
    return '%.1f MB' % (n / 1e6)


def _note(parent, text, wrap=440):
    t = wx.StaticText(parent, label=text)
    t.SetForegroundColour(GRAY)
    t.Wrap(wrap)
    return t


class SettingsDialog(wx.Dialog):
    VIEWS = [('sch', 'Schematic'), ('pcb', 'PCB'), ('3d', '3D')]
    AFTER = [('browser', 'Open it in the browser'), ('folder', 'Show it in its folder'),
             ('none', 'Do nothing')]
    UNITS = [('mm', 'Millimeters (mm)'), ('mil', 'Mils (mil)')]
    SIDES = [('top', 'Top'), ('bottom', 'Bottom')]
    LAYERS = [('default', 'Copper, silkscreen and board outline'),
              ('copper', 'Copper and board outline'),
              ('all', 'All layers'),
              ('kicad', "Match the board editor's current visibility")]

    def __init__(self, parent, config, pcb_file, board=None):
        wx.Dialog.__init__(self, parent, title='BoardPass',
                           style=wx.DEFAULT_DIALOG_STYLE | wx.RESIZE_BORDER)
        self.config = config
        self.pcb_file = pcb_file
        self.board = board
        self.project_dir = os.path.dirname(os.path.abspath(pcb_file))
        self.mode = 'relative'
        self.meta = {}
        self.variants, self.fields, self.sizes = [], [], {}
        if board is not None:
            try:
                from .core.pcb import board_metadata   # same title and revision the export uses
                self.meta = board_metadata(board, pcb_file)
            except Exception:
                pass
            self.variants = board_info.variant_names(board)
            self.fields = board_info.field_names(board)
            try:
                self.sizes = board_info.model_sizes(board, self.project_dir, model_env())
            except Exception:
                self.sizes = {}
        self.extra_fields = [f for f in (config.hidden_fields or []) if f not in self.fields]

        s = wx.BoxSizer(wx.VERTICAL)
        unsaved = board_info.editor_unsaved()
        if unsaved:
            s.Add(self._warning(unsaved), 0, wx.EXPAND | wx.LEFT | wx.RIGHT | wx.TOP, 12)

        self.book = wx.Notebook(self)
        self.book.AddPage(self._output_page(self.book), 'Output')
        self.book.AddPage(self._content_page(self.book), 'Content')
        self.book.AddPage(self._viewer_page(self.book), 'Viewer')
        self.book.AddPage(self._brand_page(self.book), 'Branding')
        s.Add(self.book, 1, wx.EXPAND | wx.LEFT | wx.RIGHT | wx.TOP, 12)

        if not unsaved:
            s.Add(_note(self, 'Built from the saved board and schematic files. These settings '
                              'are remembered for this board.', 520),
                  0, wx.LEFT | wx.RIGHT | wx.TOP, 12)

        foot = wx.BoxSizer(wx.HORIZONTAL)
        reset = wx.Button(self, label='Reset to defaults')
        reset.SetToolTip('Put every option back to its default (nothing is saved until you generate)')
        foot.Add(reset, 0, wx.ALIGN_CENTER_VERTICAL)
        foot.AddStretchSpacer()
        btns = self.CreateStdDialogButtonSizer(wx.OK | wx.CANCEL)
        self.FindWindowById(wx.ID_OK).SetLabel('Generate')
        foot.Add(btns, 0, wx.ALIGN_CENTER_VERTICAL)
        s.Add(foot, 0, wx.EXPAND | wx.ALL, 12)

        self.set_values(config)
        self.SetSizerAndFit(s)
        self.SetMinSize(self.GetSize())
        self.CentreOnParent()

        reset.Bind(wx.EVT_BUTTON, self.on_reset)
        self.Bind(wx.EVT_BUTTON, self.on_ok, id=wx.ID_OK)

    # ------------------------------------------------------------------ pages
    def _warning(self, unsaved):
        p = wx.Panel(self)
        p.SetBackgroundColour(wx.Colour(255, 244, 214))
        row = wx.BoxSizer(wx.HORIZONTAL)
        icon = wx.StaticBitmap(p, bitmap=wx.ArtProvider.GetBitmap(wx.ART_WARNING, wx.ART_MESSAGE_BOX, (24, 24)))
        what = ' and '.join(unsaved)
        txt = wx.StaticText(p, label='The %s %s unsaved changes. The viewer is built from the files on '
                                     'disk, so save first (Ctrl+S) to include them.'
                                     % (what, 'have' if len(unsaved) > 1 else 'has'))
        txt.SetForegroundColour(wx.Colour(90, 60, 0))
        txt.Wrap(470)
        row.Add(icon, 0, wx.ALL | wx.ALIGN_CENTER_VERTICAL, 8)
        row.Add(txt, 1, wx.TOP | wx.BOTTOM | wx.RIGHT | wx.ALIGN_CENTER_VERTICAL, 8)
        p.SetSizer(row)
        return p

    def _output_page(self, book):
        p = wx.Panel(book)
        grid = wx.FlexGridSizer(0, 2, 8, 8)
        grid.AddGrowableCol(1, 1)

        grid.Add(wx.StaticText(p, label='Folder'), 0, wx.ALIGN_CENTER_VERTICAL)
        row = wx.BoxSizer(wx.HORIZONTAL)
        self.dir_ctrl = wx.TextCtrl(p, size=(320, -1))
        browse = wx.Button(p, label='Browse...')
        browse.SetToolTip('Pick the output folder, starting in the project folder')
        row.Add(self.dir_ctrl, 1, wx.ALIGN_CENTER_VERTICAL)
        row.Add(browse, 0, wx.LEFT | wx.ALIGN_CENTER_VERTICAL, 6)
        grid.Add(row, 1, wx.EXPAND)

        grid.AddSpacer(0)
        mode_row = wx.BoxSizer(wx.HORIZONTAL)
        self.rb_rel = wx.RadioButton(p, label='Relative to project folder', style=wx.RB_GROUP)
        self.rb_abs = wx.RadioButton(p, label='Absolute path')
        mode_row.Add(self.rb_rel, 0, wx.RIGHT, 16)
        mode_row.Add(self.rb_abs, 0)
        grid.Add(mode_row, 0)

        grid.Add(wx.StaticText(p, label='File name'), 0, wx.ALIGN_CENTER_VERTICAL)
        self.name_ctrl = wx.TextCtrl(p)
        self.name_ctrl.SetToolTip(NAME_FORMAT_HINT)
        grid.Add(self.name_ctrl, 1, wx.EXPAND)

        grid.AddSpacer(0)
        self.preview = wx.StaticText(p, label='', style=wx.ST_ELLIPSIZE_MIDDLE)
        self.preview.SetForegroundColour(GRAY)
        grid.Add(self.preview, 1, wx.EXPAND)

        grid.Add(wx.StaticText(p, label='When done'), 0, wx.ALIGN_CENTER_VERTICAL)
        self.after_ctrl = wx.Choice(p, choices=[a[1] for a in self.AFTER])
        grid.Add(self.after_ctrl, 0)

        grid.AddSpacer(0)
        self.cb_copy = wx.CheckBox(p, label='Copy the file path to the clipboard')
        grid.Add(self.cb_copy, 0)

        s = wx.BoxSizer(wx.VERTICAL)
        s.Add(grid, 0, wx.EXPAND | wx.ALL, 10)

        last = self.config.last_output()
        if last and last.get('path'):
            box = wx.StaticBoxSizer(wx.VERTICAL, p, 'Last generated')
            sb = box.GetStaticBox()
            path = last['path']
            exists = os.path.isfile(path)
            lbl = wx.StaticText(sb, label=path, style=wx.ST_ELLIPSIZE_MIDDLE)
            lbl.SetToolTip(path)
            box.Add(lbl, 0, wx.EXPAND | wx.LEFT | wx.RIGHT | wx.TOP, 6)
            parts = last.get('parts') or {}
            detail = '%s on %s' % (_mb(last.get('size', 0)), last.get('time', '?'))
            if parts:
                detail += '  (board %s, schematic %s, 3D %s)' % (
                    _mb(parts.get('board', 0)), _mb(parts.get('schematic', 0)), _mb(parts.get('3d', 0)))
            if not exists:
                detail += '  - file no longer exists'
            box.Add(_note(sb, detail), 0, wx.LEFT | wx.RIGHT | wx.TOP, 6)
            brow = wx.BoxSizer(wx.HORIZONTAL)
            b_open = wx.Button(sb, label='Open')
            b_show = wx.Button(sb, label='Show in folder')
            b_open.Enable(exists)
            b_show.Enable(exists)
            b_open.Bind(wx.EVT_BUTTON, lambda e: open_file(path))
            b_show.Bind(wx.EVT_BUTTON, lambda e: reveal_file(path))
            brow.Add(b_open, 0, wx.RIGHT, 6)
            brow.Add(b_show, 0)
            box.Add(brow, 0, wx.ALL, 6)
            s.Add(box, 0, wx.EXPAND | wx.LEFT | wx.RIGHT | wx.BOTTOM, 10)

        p.SetSizer(s)
        browse.Bind(wx.EVT_BUTTON, self.on_browse)
        self.rb_rel.Bind(wx.EVT_RADIOBUTTON, self.on_mode)
        self.rb_abs.Bind(wx.EVT_RADIOBUTTON, self.on_mode)
        self.dir_ctrl.Bind(wx.EVT_TEXT, lambda e: self.update_preview())
        self.name_ctrl.Bind(wx.EVT_TEXT, lambda e: self.update_preview())
        return p

    def _content_page(self, book):
        p = wx.Panel(book)
        s = wx.BoxSizer(wx.VERTICAL)

        row = wx.BoxSizer(wx.HORIZONTAL)
        row.Add(wx.StaticText(p, label='Variant'), 0, wx.ALIGN_CENTER_VERTICAL | wx.RIGHT, 8)
        self.variant_ctrl = wx.Choice(p, choices=['Default'] + self.variants)
        row.Add(self.variant_ctrl, 0)
        if not self.variants:
            self.variant_ctrl.Disable()
            row.Add(_note(p, 'This board has no design variants.'), 0,
                    wx.LEFT | wx.ALIGN_CENTER_VERTICAL, 8)
        s.Add(row, 0, wx.ALL, 10)

        self.cb_sch = wx.CheckBox(p, label='Include the schematic')
        self.cb_sch.SetToolTip('Untick for a PCB and 3D only viewer')
        s.Add(self.cb_sch, 0, wx.LEFT | wx.RIGHT | wx.BOTTOM, 10)

        box = wx.StaticBoxSizer(wx.VERTICAL, p, '3D')
        sb = box.GetStaticBox()
        self.cb_3d = wx.CheckBox(sb, label='Include component 3D models')
        self.cb_dnp = wx.CheckBox(sb, label='Show DNP components in 3D')
        box.Add(self.cb_3d, 0, wx.ALL, 6)
        box.Add(self.cb_dnp, 0, wx.LEFT | wx.RIGHT | wx.BOTTOM, 6)
        g = wx.FlexGridSizer(0, 2, 6, 8)
        g.AddGrowableCol(1, 1)
        g.Add(wx.StaticText(sb, label='Leave out parts'), 0, wx.ALIGN_CENTER_VERTICAL)
        self.excl_ctrl = wx.TextCtrl(sb)
        self.excl_ctrl.SetHint('e.g. SW*, J2')
        self.excl_ctrl.SetToolTip('References left out of the 3D view, separated by commas. '
                                  'Wildcards like SW* are allowed.')
        g.Add(self.excl_ctrl, 1, wx.EXPAND)
        g.Add(wx.StaticText(sb, label='Skip models over'), 0, wx.ALIGN_CENTER_VERTICAL)
        mrow = wx.BoxSizer(wx.HORIZONTAL)
        self.max_mb = wx.SpinCtrlDouble(sb, min=0, max=1000, inc=0.5, size=(90, -1))
        self.max_mb.SetDigits(1)
        mrow.Add(self.max_mb, 0)
        mrow.Add(wx.StaticText(sb, label='MB   (0 keeps every model)'), 0,
                 wx.LEFT | wx.ALIGN_CENTER_VERTICAL, 6)
        g.Add(mrow, 0)
        box.Add(g, 0, wx.EXPAND | wx.LEFT | wx.RIGHT | wx.BOTTOM, 6)
        self.size_info = _note(sb, '', 460)
        box.Add(self.size_info, 0, wx.EXPAND | wx.LEFT | wx.RIGHT | wx.BOTTOM, 6)
        s.Add(box, 0, wx.EXPAND | wx.LEFT | wx.RIGHT | wx.BOTTOM, 10)

        s.Add(wx.StaticText(p, label='Fields shown in the properties panel'), 0, wx.LEFT | wx.RIGHT, 10)
        names = self.fields + self.extra_fields
        if names:
            self.field_ctrl = wx.CheckListBox(p, choices=names, size=(-1, 110))
            s.Add(self.field_ctrl, 1, wx.EXPAND | wx.ALL, 10)
        else:
            self.field_ctrl = None
            s.Add(_note(p, 'This board has no custom symbol fields.'), 0, wx.ALL, 10)

        p.SetSizer(s)
        self.cb_3d.Bind(wx.EVT_CHECKBOX, lambda e: self.update_3d())
        self.excl_ctrl.Bind(wx.EVT_TEXT, lambda e: self.update_3d())
        self.max_mb.Bind(wx.EVT_SPINCTRLDOUBLE, lambda e: self.update_3d())
        self.max_mb.Bind(wx.EVT_TEXT, lambda e: self.update_3d())
        return p

    def _viewer_page(self, book):
        p = wx.Panel(book)
        s = wx.BoxSizer(wx.VERTICAL)
        g = wx.FlexGridSizer(0, 2, 8, 8)

        def choice(label, items):
            g.Add(wx.StaticText(p, label=label), 0, wx.ALIGN_CENTER_VERTICAL)
            c = wx.Choice(p, choices=[i[1] for i in items])
            g.Add(c, 0)
            return c
        self.view_ctrl = choice('Open on tab', self.VIEWS)
        self.units_ctrl = choice('Units', self.UNITS)
        self.side_ctrl = choice('PCB side', self.SIDES)
        self.layers_ctrl = choice('Visible layers', self.LAYERS)
        g.Add(wx.StaticText(p, label='Pour opacity'), 0, wx.ALIGN_CENTER_VERTICAL)
        orow = wx.BoxSizer(wx.HORIZONTAL)
        self.opacity = wx.Slider(p, minValue=0, maxValue=100, size=(200, -1))
        self.opacity_lbl = wx.StaticText(p, label='', size=(40, -1))
        orow.Add(self.opacity, 0, wx.ALIGN_CENTER_VERTICAL)
        orow.Add(self.opacity_lbl, 0, wx.LEFT | wx.ALIGN_CENTER_VERTICAL, 6)
        g.Add(orow, 0)
        s.Add(g, 0, wx.ALL, 10)

        self.cb_xray = wx.CheckBox(p, label='X-ray the 3D board when something is selected')
        self.cb_mark = wx.CheckBox(p, label='Mark DNP parts on the PCB')
        self.cb_keep = wx.CheckBox(p, label='Keep view defaults saved from inside the viewer')
        for cb in (self.cb_xray, self.cb_mark, self.cb_keep):
            s.Add(cb, 0, wx.LEFT | wx.RIGHT | wx.BOTTOM, 10)
        s.Add(_note(p, 'In the viewer, "Save view as default" (information panel, with nothing '
                       'selected) writes the current tab, units, layers, opacity and panel layout '
                       'into the HTML file. While the box above is ticked, regenerating keeps '
                       'those instead of the settings on this page.'),
              0, wx.LEFT | wx.RIGHT | wx.BOTTOM, 10)
        p.SetSizer(s)
        self.opacity.Bind(wx.EVT_SLIDER, lambda e: self.opacity_lbl.SetLabel('%d%%' % self.opacity.GetValue()))
        return p

    def _brand_page(self, book):
        p = wx.Panel(book)
        s = wx.BoxSizer(wx.VERTICAL)
        g = wx.FlexGridSizer(0, 2, 8, 8)
        g.AddGrowableCol(1, 1)
        g.Add(wx.StaticText(p, label='Title'), 0, wx.ALIGN_CENTER_VERTICAL)
        self.title_ctrl = wx.TextCtrl(p)
        self.title_ctrl.SetHint(self.meta.get('title') or 'Board title')
        g.Add(self.title_ctrl, 1, wx.EXPAND)
        self.title_ctrl.Bind(wx.EVT_TEXT, lambda e: self.update_preview())
        g.Add(wx.StaticText(p, label='Company'), 0, wx.ALIGN_CENTER_VERTICAL)
        self.company_ctrl = wx.TextCtrl(p)
        self.company_ctrl.SetHint('From the title block')
        g.Add(self.company_ctrl, 1, wx.EXPAND)
        g.Add(wx.StaticText(p, label='Logo'), 0, wx.ALIGN_CENTER_VERTICAL)
        lrow = wx.BoxSizer(wx.HORIZONTAL)
        self.logo_ctrl = wx.FilePickerCtrl(
            p, message='Choose a logo image',
            wildcard='Images (*.png;*.jpg;*.jpeg;*.svg;*.gif;*.webp)|*.png;*.jpg;*.jpeg;*.svg;*.gif;*.webp',
            style=wx.FLP_OPEN | wx.FLP_FILE_MUST_EXIST | wx.FLP_USE_TEXTCTRL)
        clear = wx.Button(p, label='Clear')
        lrow.Add(self.logo_ctrl, 1, wx.ALIGN_CENTER_VERTICAL)
        lrow.Add(clear, 0, wx.LEFT | wx.ALIGN_CENTER_VERTICAL, 6)
        g.Add(lrow, 1, wx.EXPAND)
        g.AddSpacer(0)
        self.logo_preview = wx.StaticBitmap(p, size=(-1, 32))
        g.Add(self.logo_preview, 0)
        g.AddSpacer(0)
        self.logo_info = _note(p, '')
        g.Add(self.logo_info, 0)
        s.Add(g, 0, wx.EXPAND | wx.ALL, 10)
        s.Add(_note(p, 'Leave a box empty to use the value from the board. The logo replaces the '
                       'viewer icon in the top-left corner (PNG, JPG, SVG, GIF or WebP, up to %d KB).'
                       % (LOGO_MAX_BYTES // 1024)), 0, wx.LEFT | wx.RIGHT | wx.BOTTOM, 10)
        p.SetSizer(s)
        self.logo_ctrl.Bind(wx.EVT_FILEPICKER_CHANGED, lambda e: self.update_logo())
        clear.Bind(wx.EVT_BUTTON, lambda e: (self.logo_ctrl.SetPath(''), self.update_logo()))
        return p

    # ------------------------------------------------------------ set / read
    @staticmethod
    def _select(ctrl, items, key):
        keys = [i[0] for i in items]
        ctrl.SetSelection(keys.index(key) if key in keys else 0)

    def set_values(self, c):
        self.dir_ctrl.ChangeValue(c.output_dir)
        self.set_mode('absolute' if c.output_dir_mode == 'absolute' else 'relative')
        self.name_ctrl.ChangeValue(c.name_format)
        self._select(self.after_ctrl, self.AFTER, c.after_action)
        self.cb_copy.SetValue(bool(c.copy_path))

        self.variant_ctrl.SetSelection(self.variants.index(c.variant) + 1 if c.variant in self.variants else 0)
        self.cb_sch.SetValue(bool(c.include_schematic))
        self.cb_3d.SetValue(bool(c.include_3d))
        self.cb_dnp.SetValue(bool(c.include_dnp_3d))
        self.excl_ctrl.ChangeValue(c.exclude_3d or '')
        self.max_mb.SetValue(float(c.max_model_mb or 0))
        if self.field_ctrl:
            hidden = set(c.hidden_fields or [])
            for i in range(self.field_ctrl.GetCount()):
                self.field_ctrl.Check(i, self.field_ctrl.GetString(i) not in hidden)

        self._select(self.view_ctrl, self.VIEWS, c.default_view)
        self._select(self.units_ctrl, self.UNITS, c.units)
        self._select(self.side_ctrl, self.SIDES, c.pcb_side)
        self._select(self.layers_ctrl, self.LAYERS, c.layer_preset)
        self.opacity.SetValue(int(round(float(c.zone_opacity) * 100)))
        self.opacity_lbl.SetLabel('%d%%' % self.opacity.GetValue())
        self.cb_xray.SetValue(bool(c.xray))
        self.cb_mark.SetValue(bool(c.mark_dnp))
        self.cb_keep.SetValue(bool(c.keep_viewer_defaults))

        self.title_ctrl.ChangeValue(c.title or '')
        self.company_ctrl.ChangeValue(c.company or '')
        self.logo_ctrl.SetPath(c.logo or '')
        self.update_preview()
        self.update_3d()
        self.update_logo()

    def apply(self):
        c = self.config
        c.output_dir = self.dir_ctrl.GetValue().strip() or 'boardpass'
        c.output_dir_mode = self.mode
        if self.mode == 'relative' and os.path.isabs(c.output_dir):
            c.output_dir_mode = 'absolute'
        c.name_format = self.name_ctrl.GetValue().strip() or '%f-boardpass'
        c.after_action = self.AFTER[self.after_ctrl.GetSelection()][0]
        c.copy_path = self.cb_copy.GetValue()

        i = self.variant_ctrl.GetSelection()
        c.variant = self.variants[i - 1] if i > 0 else ''
        c.include_schematic = self.cb_sch.GetValue()
        c.include_3d = self.cb_3d.GetValue()
        c.include_dnp_3d = self.cb_dnp.GetValue()
        c.exclude_3d = self.excl_ctrl.GetValue().strip()
        c.max_model_mb = round(self.max_mb.GetValue(), 1)
        if self.field_ctrl:
            c.hidden_fields = [self.field_ctrl.GetString(i) for i in range(self.field_ctrl.GetCount())
                               if not self.field_ctrl.IsChecked(i)]

        c.default_view = self.VIEWS[self.view_ctrl.GetSelection()][0]
        c.units = self.UNITS[self.units_ctrl.GetSelection()][0]
        c.pcb_side = self.SIDES[self.side_ctrl.GetSelection()][0]
        c.layer_preset = self.LAYERS[self.layers_ctrl.GetSelection()][0]
        c.zone_opacity = self.opacity.GetValue() / 100.0
        c.xray = self.cb_xray.GetValue()
        c.mark_dnp = self.cb_mark.GetValue()
        c.keep_viewer_defaults = self.cb_keep.GetValue()

        c.title = self.title_ctrl.GetValue().strip()
        c.company = self.company_ctrl.GetValue().strip()
        c.logo = self.logo_ctrl.GetPath().strip()

    def on_reset(self, _evt):
        defaults = types.SimpleNamespace(**{k: (list(v) if isinstance(v, list) else v)
                                            for k, v in Config.DEFAULTS.items()})
        self.set_values(defaults)

    # ---------------------------------------------------- output folder
    def full_dir(self):
        text = self.dir_ctrl.GetValue().strip() or 'boardpass'
        text = os.path.expanduser(os.path.expandvars(text))
        if self.mode == 'absolute' and os.path.isabs(text):
            return os.path.normpath(text)
        return os.path.normpath(os.path.join(self.project_dir, text))

    def as_mode(self, path, mode):
        """Express absolute `path` for `mode`; None if it can't be made relative."""
        if mode == 'absolute':
            return path
        try:
            return os.path.relpath(path, self.project_dir)
        except ValueError:      # different drive on Windows
            return None

    def set_mode(self, mode):
        self.mode = mode
        (self.rb_abs if mode == 'absolute' else self.rb_rel).SetValue(True)

    def on_mode(self, _evt):
        new = 'absolute' if self.rb_abs.GetValue() else 'relative'
        if new == self.mode:
            return
        text = self.as_mode(self.full_dir(), new)
        if text is None:
            wx.MessageBox('That folder is on a different drive than the project, so it can only '
                          'be stored as an absolute path.', 'BoardPass',
                          wx.ICON_INFORMATION, self)
            self.set_mode('absolute')
            return
        self.mode = new
        self.dir_ctrl.ChangeValue(text)
        self.update_preview()

    def on_browse(self, _evt):
        dlg = wx.DirDialog(self, 'Choose the output folder', defaultPath=self.project_dir,
                           style=wx.DD_DEFAULT_STYLE)
        try:
            if dlg.ShowModal() != wx.ID_OK:
                return
            path = dlg.GetPath()
        finally:
            dlg.Destroy()
        text = self.as_mode(path, self.mode)
        if text is None:
            self.set_mode('absolute')
            text = path
        self.dir_ctrl.ChangeValue(text)
        self.update_preview()

    def update_preview(self):
        meta = dict(self.meta)
        title = self.title_ctrl.GetValue().strip() if hasattr(self, 'title_ctrl') else ''
        if title:
            meta['title'] = title
        name = process_name(self.name_ctrl.GetValue().strip() or '%f-boardpass', self.pcb_file, meta)
        full = os.path.join(self.full_dir(), name)
        self.preview.SetLabel(full)
        self.preview.SetToolTip(full)

    # ---------------------------------------------------- 3D / logo
    def update_3d(self):
        on = self.cb_3d.GetValue()
        for w in (self.cb_dnp, self.excl_ctrl, self.max_mb):
            w.Enable(on)
        if not self.sizes:
            self.size_info.SetLabel('No 3D model files were found for this board.' if on else '')
            return
        total = sum(self.sizes.values())
        text = '3D model files on disk: %s across %d parts.' % (_mb(total), len(self.sizes))
        skipped = board_info.excluded_refs(self.sizes, self.excl_ctrl.GetValue(), self.max_mb.GetValue())
        if skipped:
            refs = sorted(skipped)
            text += ' Leaving out %d (%s): %s%s' % (
                len(refs), _mb(sum(self.sizes[r] for r in refs)), ', '.join(refs[:8]),
                ', ...' if len(refs) > 8 else '')
        largest = sorted(self.sizes.items(), key=lambda kv: -kv[1])[:3]
        text += '\nLargest: ' + ', '.join('%s %s' % (r, _mb(n)) for r, n in largest)
        self.size_info.SetLabel(text if on else '')
        self.size_info.Wrap(460)
        self.size_info.GetParent().Layout()

    def update_logo(self):
        path = self.logo_ctrl.GetPath()
        self.logo_preview.SetBitmap(wx.NullBitmap)
        info = ''
        if path and os.path.isfile(path):
            size = os.path.getsize(path)
            info = '%d KB' % max(1, size // 1024)
            if size > LOGO_MAX_BYTES:
                info += ' - too large, it will be left out'
            if not path.lower().endswith('.svg'):
                img = wx.Image(path)
                if img.IsOk() and img.GetHeight():
                    h = 32
                    w = max(1, int(img.GetWidth() * h / img.GetHeight()))
                    self.logo_preview.SetBitmap(wx.Bitmap(img.Scale(w, h, wx.IMAGE_QUALITY_HIGH)))
        elif path:
            info = 'File not found'
        self.logo_info.SetLabel(info)
        self.logo_preview.GetParent().Layout()

    def on_ok(self, evt):
        text = self.dir_ctrl.GetValue().strip()
        if self.mode == 'absolute' and text and not os.path.isabs(os.path.expandvars(text)):
            self.book.SetSelection(0)
            wx.MessageBox('"%s" is not an absolute path. Choose "Relative to project folder" '
                          'or enter a full path.' % text, 'BoardPass',
                          wx.ICON_WARNING, self)
            return
        evt.Skip()
