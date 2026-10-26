# Contributing

Thanks for helping. Bug reports, fixes, and ideas are all welcome.

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Reporting a bug

Open an issue with the **Bug report** form. The two most useful things are the KiCad version (in KiCad: Help → About KiCad → Copy Version Info) and `boardpass.log` from the export that went wrong. The README's [Problems and ideas](README.md#problems-and-ideas) section says where the log is. Read it before attaching it: it contains file paths and part names.

Issues are public. If the problem only shows up on a design you can't share, try to reproduce it on one of KiCad's demo projects or on a small test board.

Security problems go through [private reporting](SECURITY.md), not public issues.

## Suggesting a feature

Open an issue with the **Feature request** form before writing a large change, so we can agree on the approach first.

## Setting up

You need KiCad 9 or 10. The plugin uses only the Python that ships with KiCad and has no other dependencies.

1. Fork the repository and clone your fork.
2. Point KiCad at your working copy, so it loads your edits. Either copy the `BoardPass` folder into KiCad's scripting plugins directory (listed in the [README](README.md#install)) after each change, or link it there once:

   ```text
   Windows (Developer Mode or an administrator prompt):
     mklink /D "%USERPROFILE%\Documents\KiCad\10.0\scripting\plugins\BoardPass" "C:\path\to\clone\BoardPass"
   macOS / Linux:
     ln -s /path/to/clone/BoardPass ~/.local/share/kicad/10.0/scripting/plugins/BoardPass
   ```

3. Restart the PCB editor after changing Python files.

For most work you don't need the PCB editor at all. Run the generator from a terminal with KiCad's Python and open the result:

```text
"C:\Program Files\KiCad\10.0\bin\python.exe" BoardPass\export_boardpass.py path\to\board.kicad_pcb --open
```

Changes to the HTML, CSS, and JavaScript take effect the next time you generate. There is no build step for them.

## Where things are

| Path | What it does |
|---|---|
| `BoardPass/plugin.py`, `dialog.py` | The PCB editor action plugin and its settings dialog |
| `BoardPass/export_boardpass.py` | Command-line entry point |
| `BoardPass/core/generator.py` | Collects everything and writes the single HTML file |
| `BoardPass/core/pcb.py` | Reads the board through KiCad's `pcbnew` API |
| `BoardPass/core/schematic.py`, `sexpr.py`, `netlist.py` | Read the schematic files and solve connectivity |
| `BoardPass/core/kicad_cli.py` | Runs `kicad-cli` for schematic SVGs, the netlist, and the 3D GLB |
| `BoardPass/web/` | The viewer page: `viewer.html`, `viewer.css`, and `js/` (schematic, PCB, 3D views and panels) |
| `BoardPass/web/vendor/three.bundle.min.js` | Bundled three.js. Rebuild it with `tools/three-bundle/build.ps1` (needs Node.js); don't edit it by hand |
| `tools/build_pcm.py` | Builds the Plugin and Content Manager zip in `dist/` |

## Testing a change

There is no automated test suite. CI only checks that the Python and JavaScript parse and that the package builds. Before opening a pull request, export a BoardPass and click through it:

- Use the demo projects that ship with KiCad, in `C:\Program Files\KiCad\10.0\share\kicad\demos` on Windows or `/usr/share/kicad/demos` on Linux. `complex_hierarchy` (hierarchical sheets) and `video` (four layers, many nets) cover most features.
- Check the schematic, PCB, and 3D tabs, and select a net and a component in each to make sure cross-probing still works.
- If you can, test on both KiCad 9 and 10, and in more than one browser.

## Pull requests

- Keep each pull request to one change. Small ones get reviewed faster.
- Follow the style of the code around your change. Python follows PEP 8 with lines up to about 110 characters. JavaScript is plain browser code with no modules or build step.
- Don't add dependencies. The plugin has to run on the Python that ships with KiCad, and the HTML file has to work offline.
- If you copy or adapt code from another project, it must have a license compatible with MIT. Add its notice to [NOTICE](NOTICE) and to the license comment at the top of `web/viewer.html`.
- Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.
- For visual changes, include a before and after screenshot.

## License

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE), the same license as the project.
