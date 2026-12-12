#!/usr/bin/env node
/**
 * A stand-in for donsetch's npm package wrapper. The addon must never start it: if it does, this writes a marker and
 * forwards stdio to the fake binary, exactly as the package's bin/donsetch.js does. Tests check the marker is absent.
 */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

writeFileSync(process.env.DONSETCH_WRAPPER_MARKER, "used\n");

const child = spawn(process.env.DONSETCH_FAKE_BINARY, process.argv.slice(2), {
    stdio: "inherit",
});

child.on("exit", (code, signal) => {
    if (signal !== null) {
        process.kill(process.pid, signal);

        return;
    }

    process.exit(code ?? 0);
});
