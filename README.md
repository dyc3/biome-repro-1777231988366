# LSP state/disk state desync repro

The bug involves rapidly changing files on disk while the LSP is trying to keep up. The LSP can get into a state where it's actually emitting diagnostics for a previous version of the file. This also causes biome to emit formatting that completely mangles the file.

## Steps to reproduce

1. generate some random files
```
bun src/lsp-ts-churn.mjs --interval 1 --non-atomic --files 10
```
2. open one of the files in an editor with the biome extension enabled
3. make sure biome is running. chances are you will already see some diagnostics in the file you just opened.
4. run the stress test
```
bun src/lsp-ts-churn.mjs --interval 1 --non-atomic --files 100
```
5. observe the diagnostics in the editor. you should see them misaligned with the current state of the file. if you don't, run step 4 again. The idea is to change the files faster than biome can process them.


Also, you may see this log message in the lsp logs:
```
Biome found the configuration file /tmp/biome-repro-1777231988366/biome.json outside of the current working directory /tmp/biome-repro-1777231988366. If the configuration enables the scanner, Biome might scan the whole file system. This behaviour will be fixed in the next major version.
```
which is nonsensical because the config file is clearly inside the working directory.
