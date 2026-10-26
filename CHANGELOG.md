# Changelog

Notable changes to this project are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.0] - 2026-12-08

First public release.

### Added

- KiCad action plugin and command-line script that write one self-contained HTML file per board, with nothing to install and no network needed to view it.
- Schematic view with every sheet, hierarchy navigation, and your KiCad schematic colors.
- PCB view with every copper layer, soldermask, paste, silkscreen, and the board outline, plus layer tabs, visibility and opacity controls, distance measurement, and track length sums.
- 3D view with component models, top, bottom, and isometric views, and an X-Ray mode that shows a net on the inner layers.
- Cross-probing: selecting a net or component in any view highlights it in the others.
- Information pane with properties, connectivity across sheets, board layers used, and pins.
- Search across components, nets, and values.
- Settings dialog for the output folder, file name, design variant, and 3D model options.
- An export log, `boardpass.log`, to attach to bug reports.

[Unreleased]: https://github.com/jsickafoose/BoardPass/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/jsickafoose/BoardPass/releases/tag/v1.0.0
