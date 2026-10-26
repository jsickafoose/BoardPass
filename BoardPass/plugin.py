"""pcbnew Action Plugin (SWIG) wrapper around the BoardPass generator."""

import os

import pcbnew
import wx

from .core.config import Config
from .core.generator import Logger, generate, open_file, reveal_file
from .dialog import SettingsDialog


def copy_to_clipboard(text):
    if wx.TheClipboard.Open():
        try:
            wx.TheClipboard.SetData(wx.TextDataObject(text))
            wx.TheClipboard.Flush()
        finally:
            wx.TheClipboard.Close()


class BoardPassPlugin(pcbnew.ActionPlugin):
    def defaults(self):
        self.name = 'Export BoardPass'
        self.category = 'Read PCB'
        self.description = ('Export a BoardPass: one HTML file with linked schematic, PCB and 3D views '
                            'that anyone on the team can open without KiCad.')
        self.show_toolbar_button = True
        here = os.path.dirname(os.path.abspath(__file__))
        self.icon_file_name = os.path.join(here, 'icon.png')
        self.dark_icon_file_name = os.path.join(here, 'icon.png')

    def Run(self):
        board = pcbnew.GetBoard()
        pcb_file = board.GetFileName()
        parent = wx.FindWindowByName('PcbFrame') or None
        if not pcb_file:
            wx.MessageBox('Please save the board before generating the viewer.',
                          'BoardPass', wx.ICON_WARNING)
            return
        config = Config(project=pcb_file)
        dlg = SettingsDialog(parent, config, pcb_file, board)
        try:
            if dlg.ShowModal() != wx.ID_OK:
                return
            dlg.apply()
            config.save()
        finally:
            dlg.Destroy()

        progress = wx.ProgressDialog('BoardPass', 'Starting...', maximum=100,
                                     parent=parent, style=wx.PD_APP_MODAL | wx.PD_AUTO_HIDE)

        def report(msg):
            progress.Pulse(msg)
            wx.Yield()

        def close_progress():
            # Destroy() is deferred on Windows; hide first so the dialog
            # doesn't cover the message box shown next.
            progress.Hide()
            progress.Destroy()
            wx.Yield()

        log = Logger(cli=False, progress=report)
        log_note = ('\n\nThe log of this export is at:\n%s' % log.path) if log.path else ''
        try:
            out = generate(pcb_file, board=board, config=config, logger=log)
        except Exception as e:
            close_progress()
            wx.MessageBox('Generation failed:\n%s%s\n\nTo report the problem, attach the log to a new issue '
                          'at https://github.com/jsickafoose/BoardPass/issues' % (e, log_note),
                          'BoardPass', wx.ICON_ERROR)
            return
        close_progress()
        config.record_output(getattr(config, 'last_stats', None) or {'path': out})
        if config.copy_path:
            copy_to_clipboard(out)
        if log.warnings:
            wx.MessageBox('Viewer written to:\n%s\n\nWarnings:\n- %s%s' % (
                out, '\n- '.join(log.warnings[:10]), log_note), 'BoardPass',
                wx.ICON_INFORMATION)
        if config.after_action == 'browser':
            open_file(out)
        elif config.after_action == 'folder':
            reveal_file(out)
