# Security policy

## Supported versions

Only the latest release gets security fixes.

## Reporting a vulnerability

Please don't report security problems in a public issue.

Report them privately instead. Open the repository's [Security tab](https://github.com/jsickafoose/BoardPass/security) and choose **Report a vulnerability**. Only the maintainer can see the report.

Include:

- what an attacker could do, and what they need to have or control (for example, a crafted board or schematic file)
- steps or a minimal file that reproduce it
- the plugin version, KiCad version, operating system, and browser

This is a volunteer project. You should get a reply within a week. Once a fix is released, the advisory is published and you're credited, unless you'd rather not be.

## Scope

Things worth reporting include:

- a KiCad project file that makes the plugin run commands or write files outside the chosen output folder
- text from a design (component values, net names, sheet names, and so on) that runs as script when the generated HTML is opened
- the generated HTML loading anything from the network
