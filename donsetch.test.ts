import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

// Pi Pocket's test helpers set up a temporary Pi install before anything from its src/ loads.
const pocketDir = process.env.PI_POCKET_REPO ?? join(homedir(), "pi-pocket");
const { cleanUp, lastText, modelTexts, newSession, openApp, owner, root, say, scriptedModel } = await import(
    pathToFileURL(join(pocketDir, "test", "helpers.ts")).href
);
const { fauxAssistantMessage, fauxText, fauxToolCall } = await import("@earendil-works/pi-ai/providers/faux");

const fakeDir = mkdtempSync(join(tmpdir(), "donsetch-pi-durable-"));
const fakeBinary = join(fakeDir, "fake-donsetch.mjs");

copyFileSync(join(import.meta.dirname, "scripts", "fake-donsetch.mjs"), fakeBinary);
chmodSync(fakeBinary, 0o755);

const packageDir = join(root, "agent", "npm", "node_modules", "donsetch");
const packageVersion = "5.7.10";
const binaryName = process.platform === "win32" ? "donsetch.exe" : "donsetch";
const wrapper = join(packageDir, "bin", "donsetch.js");
const packageBinary = join(packageDir, "binaries", binaryName);
const cacheBinary = (label: string) =>
    join(join(fakeDir, "cache", label), "npm", packageVersion, `${process.platform}-${process.arch}`, binaryName);

after(() => {
    delete process.env.DONSETCH_BINARY;
    delete process.env.DONSETCH_CACHE_DIR;
    delete process.env.DONSETCH_FAKE_BINARY;
    delete process.env.DONSETCH_WRAPPER_MARKER;
    rmSync(packageDir, { recursive: true, force: true });
    rmSync(fakeDir, { recursive: true, force: true });
});
after(cleanUp);

function fetchModel() {
    return scriptedModel((context) => {
        const { role, text } = lastText(context as never);

        if (role === "toolResult") {
            return fauxAssistantMessage([fauxText(`tool said: ${text}`)]);
        }

        return fauxAssistantMessage([fauxToolCall("web_fetch", { url: "https://example.com" })], {
            stopReason: "toolUse",
        });
    });
}

test("donsetch discovers web_fetch and returns its content", async () => {
    process.env.DONSETCH_BINARY = fakeBinary;

    const dropIns = join(root, "data", "extensions");

    mkdirSync(dropIns, { recursive: true });
    copyFileSync(join(import.meta.dirname, "donsetch.ts"), join(dropIns, "donsetch.ts"));

    const app = await openApp(fetchModel());

    try {
        await app.setExtensionEnabled(owner(app), "donsetch.ts", true);
        const id = await newSession(app);

        await say(app, id, "Fetch https://example.com");

        const answer = (await modelTexts(app, id)).at(-1) ?? "";

        assert.match(answer, /URL: https:\/\/example\.com/);
        assert.match(answer, /This is test content\./);
    } finally {
        await app.close();
    }
});

test("loads the standard tools when the binary is missing", async () => {
    process.env.DONSETCH_BINARY = join(fakeDir, "missing-donsetch");

    const dataDir = join(root, "missing-data");
    const dropIns = join(dataDir, "extensions");

    mkdirSync(dropIns, { recursive: true });
    copyFileSync(join(import.meta.dirname, "donsetch.ts"), join(dropIns, "donsetch.ts"));

    const app = await openApp(fetchModel(), dataDir);

    try {
        await app.setExtensionEnabled(owner(app), "donsetch.ts", true);
        const id = await newSession(app);

        await say(app, id, "Fetch https://example.com");

        const answer = (await modelTexts(app, id)).at(-1) ?? "";

        assert.match(answer, /DONSETCH_BINARY|not found|not an executable/);
    } finally {
        await app.close();
    }
});

/** A fresh Pi npm package: a wrapper and a pinned package.json, but no native binary yet. */
function installNpmPackage() {
    rmSync(packageDir, { recursive: true, force: true });
    mkdirSync(dirname(wrapper), { recursive: true });
    writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name: "donsetch", version: packageVersion }));
    copyFileSync(join(import.meta.dirname, "scripts", "fake-donsetch-wrapper.mjs"), wrapper);
    chmodSync(wrapper, 0o755);
}

/** Put a working fake binary at `path`, optionally with a `.version` stamp. */
function placeBinary(path: string, stamp?: string) {
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(fakeBinary, path);
    chmodSync(path, 0o755);

    if (stamp !== undefined) {
        writeFileSync(`${path}.version`, stamp);
    }
}

/** Point the addon at the npm package and an isolated user cache for one test. */
function useNpmPackage(label: string) {
    delete process.env.DONSETCH_BINARY;
    process.env.DONSETCH_CACHE_DIR = join(fakeDir, "cache", label);
    process.env.DONSETCH_FAKE_BINARY = fakeBinary;
    process.env.DONSETCH_WRAPPER_MARKER = join(fakeDir, label, "wrapper-used");
}

async function openDonsetch(label: string) {
    const dataDir = join(root, `${label}-data`);
    const dropIns = join(dataDir, "extensions");

    mkdirSync(dropIns, { recursive: true });
    copyFileSync(join(import.meta.dirname, "donsetch.ts"), join(dropIns, "donsetch.ts"));

    const app = await openApp(fetchModel(), dataDir);

    await app.setExtensionEnabled(owner(app), "donsetch.ts", true);

    return app;
}

async function fetchOnce(app: Awaited<ReturnType<typeof openDonsetch>>) {
    const id = await newSession(app);

    await say(app, id, "Fetch https://example.com");

    const raw = (await modelTexts(app, id)).at(-1) ?? "";
    const blocks = JSON.parse(raw) as { type: string; text?: string }[];

    return blocks.map((block) => block.text ?? "").join("\n");
}

test("with only the npm wrapper installed, a call shows the command and never starts it", async () => {
    useNpmPackage("only-wrapper");
    installNpmPackage();

    const app = await openDonsetch("only-wrapper");

    try {
        const answer = await fetchOnce(app);

        assert.match(answer, /donsetch binary not found/);
        assert.ok(answer.includes(`node "${wrapper}" --version`));
        assert.doesNotMatch(answer, /Install it with/);
        assert.equal(existsSync(process.env.DONSETCH_WRAPPER_MARKER!), false);
    } finally {
        await app.close();
    }
});

test("starts a package binary whose stamp matches the package", async () => {
    useNpmPackage("stamped-binary");
    installNpmPackage();
    placeBinary(packageBinary, packageVersion);

    const app = await openDonsetch("stamped-binary");

    try {
        const answer = await fetchOnce(app);

        assert.match(answer, /URL: https:\/\/example\.com/);
        assert.match(answer, /This is test content\./);
        assert.equal(existsSync(process.env.DONSETCH_WRAPPER_MARKER!), false);
    } finally {
        await app.close();
    }
});

test("starts a binary found only in donsetch's user cache", async () => {
    useNpmPackage("cached-binary");
    installNpmPackage();
    placeBinary(cacheBinary("cached-binary"));

    const app = await openDonsetch("cached-binary");

    try {
        const answer = await fetchOnce(app);

        assert.match(answer, /URL: https:\/\/example\.com/);
        assert.match(answer, /This is test content\./);
        assert.equal(existsSync(process.env.DONSETCH_WRAPPER_MARKER!), false);
    } finally {
        await app.close();
    }
});

test("still starts a package binary with an older stamp", async () => {
    useNpmPackage("older-stamp");
    installNpmPackage();
    placeBinary(packageBinary, "5.7.9");

    const app = await openDonsetch("older-stamp");

    try {
        const answer = await fetchOnce(app);

        assert.match(answer, /URL: https:\/\/example\.com/);
        assert.match(answer, /This is test content\./);
        assert.equal(existsSync(process.env.DONSETCH_WRAPPER_MARKER!), false);
    } finally {
        await app.close();
    }
});

test("finds the binary in a later conversation without reloading the extension", async () => {
    useNpmPackage("later-session");
    installNpmPackage();

    const app = await openDonsetch("later-session");

    try {
        const first = await fetchOnce(app);

        assert.ok(first.includes(`node "${wrapper}" --version`));

        // What the one-time command in the error does: leave a current binary in the package.
        placeBinary(packageBinary, packageVersion);

        const next = await fetchOnce(app);

        assert.match(next, /URL: https:\/\/example\.com/);
        assert.match(next, /This is test content\./);
        assert.equal(existsSync(process.env.DONSETCH_WRAPPER_MARKER!), false);
    } finally {
        await app.close();
    }
});
