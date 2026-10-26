# BoardPass

[![Sponsor on GitHub](https://img.shields.io/badge/Sponsor-on%20GitHub-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/jsickafoose)

**Share your KiCad design with people who don't have KiCad.**

BoardPass is a KiCad plugin that exports your design as one HTML file. Hand it to the firmware developer checking which pin drives a signal, the technician looking for where a part gets soldered, or the test engineer probing a net. They open it in a browser and get three linked views: the schematic, the PCB, and a 3D board. Click a net or a component in any view and it is highlighted in the others.

The single generated HTML file embeds the schematic pages, the board geometry, and the component 3D models. Nothing else has to be installed, and the page does not need a network connection, so you can email it or put it on a shared drive.

It runs from the PCB editor on KiCad 9 and 10. KiCad 11 support is in progress.

The pictures below show this plugin’s output for the `complex_hierarchy` and `video` [demo projects that ship with KiCad](https://gitlab.com/kicad/code/kicad/-/tree/master/demos) (© the KiCad developers, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)). The screenshots are licensed under CC BY-SA 4.0 too. See [NOTICE](NOTICE).

## Schematic

Selecting a component fades the rest of the sheet and opens its value, footprint, pins, and the sheets it appears on. The colors are the ones from your KiCad schematic theme.

![A selected op-amp on a hierarchical sheet, with its properties beside it](docs/images/schematic.png)

## Nets across sheets

Selecting a net highlights it on the current sheet. The information pane lists every other sheet that uses it, the board layers it occupies, and its pins. Click a sheet in that list to open it.

![Net /DQ0 highlighted on one sheet of the video demo, with five sheets listed under Connectivity](docs/images/connectivity.png)

## PCB

The PCB tab draws every copper layer, soldermask, paste, silkscreen, and the board outline. The same net stays selected when you switch from the schematic. Layer tabs along the bottom change which layer is on top, and the Layers menu sets visibility and opacity.

![The same net drawn in top, inner, and bottom copper on the video demo board](docs/images/pcb.png)

Ctrl+click or Shift+click track segments to add them up. The pane shows the total length and the length on each layer.

## 3D

The 3D tab loads the component models KiCad can find and draws the selected net on the outer copper. Turn on X-Ray to fade the board and show that net on the inner layers as well, including vias between them. With X-Ray off, the rest of the board fades by the same amount and only the top and bottom copper stay highlighted. X-ray off makes it easier to spot accessible pads, especially when the same net has a large copper pour within the board.

![The video demo board in 3D, with /DQ0 still selected](docs/images/3d.png)

## Install

Save the schematic and the board first. The schematic pages and the 3D models are read from the files on disk. The PCB view uses the board open in the editor.

**From a release.** Download `BoardPass-<version>-pcm.zip` from the [releases page](https://github.com/jsickafoose/BoardPass/releases). In KiCad, open Plugin and Content Manager, choose Install from File, and pick the zip. Restart the PCB editor.

**From this tree.** Build the same zip and install it the same way:

```text
"C:\Program Files\KiCad\10.0\bin\python.exe" tools\build_pcm.py
```

The zip is written to `dist/`.

**By hand.** Copy the `BoardPass` folder into KiCad’s scripting plugins directory and restart the PCB editor.

- Windows: `Documents\KiCad\10.0\scripting\plugins\` (use `9.0` on KiCad 9)
- macOS: `~/Library/Application Support/kicad/scripting/plugins/`
- Linux: `~/.local/share/kicad/10.0/scripting/plugins/`

Then open the board and run **Export BoardPass**, from the toolbar button or from Tools → External Plugins. The default output is `boardpass/<board>-boardpass.html` next to the board.

You can also run it without the dialog, using KiCad’s Python:

```text
"C:\Program Files\KiCad\10.0\bin\python.exe" BoardPass\export_boardpass.py path\to\board.kicad_pcb --open
```

A current Chrome, Edge, Firefox, or Safari is enough to open the result. The page asks the browser for the high-performance GPU. If the browser is rendering in software, the information pane says so.

## Problems and ideas

Report bugs and suggest features in [Issues](https://github.com/jsickafoose/BoardPass/issues). Issues are public, so don’t attach a design you can’t share. Report security problems privately as described in [SECURITY.md](SECURITY.md).

**Attach the log to a bug report.** Each export writes a log, `boardpass.log`, to KiCad’s settings folder, replacing the one from the previous export. When an export fails or finishes with warnings, the message shows where the log is. The command-line export prints the path on its last line. By default the folder is:

- Windows: `%APPDATA%\kicad\10.0\` (use `9.0` on KiCad 9)
- macOS: `~/Library/Preferences/kicad/10.0/`
- Linux: `~/.config/kicad/10.0/`

To report a problem, export again so the log describes it, then attach `boardpass.log` to the Bug report form. The log lists the KiCad and BoardPass versions, your settings, the file paths, and each step with KiCad’s output. It names your board and parts but doesn’t contain the design. Read it before attaching it, and edit out anything you don’t want public.

If the problem is in the viewer page rather than the export, open the browser’s developer console (F12, then Console) and copy any red errors into the report.

KiCad marks the board as modified after any action plugin runs, even one that changes nothing. BoardPass doesn’t edit the board, so you don’t need to save it after exporting.

Pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to set up and test a change. Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Changes in each release are listed in [CHANGELOG.md](CHANGELOG.md).

## Supporting the project

The plugin is free. If you found it helpful, you can buy me a beer through [GitHub Sponsors](https://github.com/sponsors/jsickafoose).

## AI note

This plugin was vibed with the help of AI. If you find a bug, please report it. [Reporting a bug](CONTRIBUTING.md#reporting-a-bug) explains what to include.

## Credits

The inspiration that it's possible to create a single interactive HTML file for a KiCad board comes from [Interactive HTML BOM](https://github.com/openscopeproject/InteractiveHtmlBom) by qu1ck. The pad and board-geometry parsing here started from that project. See [NOTICE](NOTICE) for the license text that covers those portions.

The 3D view is rendered with [three.js](https://github.com/mrdoob/three.js), which is bundled into the page.

The screenshots use KiCad’s `complex_hierarchy` and `video` demo projects by the KiCad developers, licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

## License

The code is licensed under [MIT](LICENSE). Third-party notices are in [NOTICE](NOTICE).

The screenshots in `docs/images` are licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), because they show KiCad’s demo projects.
