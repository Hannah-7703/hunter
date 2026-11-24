Noto Serif SC source font
=========================

This directory retains only the variable source font:
  NotoSerifSC-VariableFont_wght.ttf

It is development input for `web/scripts/generate_noto_serif_sc_subsets.py`.
That script creates the WOFF2 Unicode-range subsets in
`web/public/fonts/noto-serif-sc/`; the application loads those WOFF2 files at
runtime through `src/styles/desktop.css`.

The static TTF instances are intentionally not retained. Use the variable font
when regenerating the web subsets.

License
-------

See OFL.txt for the SIL Open Font License 1.1 terms governing this font.