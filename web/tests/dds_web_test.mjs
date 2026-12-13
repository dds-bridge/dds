/**
 * Unit tests for DDS Web JS layers (Node built-in test runner).
 *
 * Run with:
 *    bazelisk test //web:dds_web_js_test
 * or: python -m unittest web.tests.test_dds_web_js
 * or: node --test web/tests/dds_web_test.mjs
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const DIRECTIONS = ["north", "east", "south", "west"];
const SUITS = ["spades", "hearts", "diamonds", "clubs"];

/** Compact PBN remainCards for the part-score sample deal. */
const PART_SCORE_PBN =
    "N:AQ85.AK976.5.J87 JT.QJ5432.Q9.KQ9 972..JT863.A6432 K643.T8.AK742.T5";

/** Same deal with West empty (three-hand fixture used by incomplete-deal tests). */
const THREE_HANDS_PART_SCORE_PBN =
    "N:AQ85.AK976.5.J87 JT.QJ5432.Q9.KQ9 972..JT863.A6432 ...";

/**
 * Expand a PBN remainCards string into createMockDocument field values.
 * Does not validate uniqueness or equal hand lengths (tests may need partial deals).
 */
function fieldsFromPbn(pbn) {
    const text = String(pbn).trim();
    const match = /^([NESW]):\s*(.+)$/i.exec(text);
    if (!match) {
        throw new Error(`fieldsFromPbn: expected N:/E:/S:/W: deal, got ${JSON.stringify(pbn)}`);
    }
    const startIndex = "NESW".indexOf(match[1].toUpperCase());
    const hands = match[2].trim().split(/\s+/).filter(Boolean);
    if (hands.length !== 4) {
        throw new Error(`fieldsFromPbn: need 4 hands, got ${hands.length}`);
    }
    const out = {};
    for (let i = 0; i < 4; i++) {
        const direction = DIRECTIONS[(startIndex + i) % 4];
        const parts = hands[i].split(".");
        if (parts.length !== 4) {
            throw new Error(
                `fieldsFromPbn: hand ${i} must have 4 suit holdings, got ${hands[i]}`
            );
        }
        for (let s = 0; s < 4; s++) {
            out[`${direction}_${SUITS[s]}`] = parts[s] === "-" ? "" : parts[s];
        }
    }
    return out;
}

/** Four dotted NESW holdings from a PBN remainCards string (for fillFormWithTestData). */
function neswFromPbn(pbn) {
    const fields = fieldsFromPbn(pbn);
    return DIRECTIONS.map((direction) =>
        SUITS.map((suit) => fields[`${direction}_${suit}`]).join(".")
    );
}

function findWebJsPath(fileName, envKey) {
    if (process.env[envKey] && existsSync(process.env[envKey])) {
        return process.env[envKey];
    }

    const here = dirname(fileURLToPath(import.meta.url));
    const adjacent = join(here, "..", fileName);
    if (existsSync(adjacent)) {
        return adjacent;
    }

    for (const base of [process.env.TEST_SRCDIR, process.env.RUNFILES_DIR]) {
        if (!base) {
            continue;
        }
        for (const sub of [`web/${fileName}`, `_main/web/${fileName}`]) {
            const candidate = join(base, sub);
            if (existsSync(candidate)) {
                return candidate;
            }
        }
    }

    throw new Error(`${fileName} not found`);
}

/** Reject if `promise` does not settle within `ms` (clears the timer either way). */
function withTimeout(promise, ms, message) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function createMockDocument(initialValues = {}) {
    if (typeof initialValues === "string") {
        initialValues = fieldsFromPbn(initialValues);
    }
    const store = new Map();
    const listeners = new Map();

    const makeElement = (id) => {
        const elementListeners = new Map();
        const element = {
            id,
            value: initialValues[id] ?? "",
            innerHTML: "",
            disabled: false,
            hidden: false,
            className: "",
            style: {},
            selectionStart: 0,
            selectionEnd: 0,
            attributes: {},
            classList: {
                add(name) {
                    const classes = new Set(
                        element.className.split(/\s+/).filter(Boolean)
                    );
                    classes.add(name);
                    element.className = [...classes].join(" ");
                },
                remove(name) {
                    const classes = new Set(
                        element.className.split(/\s+/).filter(Boolean)
                    );
                    classes.delete(name);
                    element.className = [...classes].join(" ");
                },
                contains(name) {
                    return element.className.split(/\s+/).includes(name);
                },
            },
            focus() {
                documentRef.activeElement = element;
            },
            setSelectionRange(start, end = start) {
                this.selectionStart = start;
                this.selectionEnd = end;
            },
            setAttribute(name, value) {
                this.attributes[name] = String(value);
            },
            getAttribute(name) {
                return Object.prototype.hasOwnProperty.call(this.attributes, name)
                    ? this.attributes[name]
                    : null;
            },
            hasAttribute(name) {
                return Object.prototype.hasOwnProperty.call(this.attributes, name);
            },
            removeAttribute(name) {
                delete this.attributes[name];
            },
            addEventListener(type, listener) {
                const typeListeners = elementListeners.get(type) ?? [];
                typeListeners.push(listener);
                elementListeners.set(type, typeListeners);
            },
            dispatch(type, event) {
                for (const listener of elementListeners.get(type) ?? []) {
                    listener({ ...event, target: element });
                }
            },
            options: [],
            appendChild(child) {
                this.options.push(child);
                return child;
            },
            remove(index) {
                this.options.splice(index, 1);
            },
        };
        store.set(id, element);
        return element;
    };

    for (const direction of DIRECTIONS) {
        for (const suit of SUITS) {
            makeElement(`${direction}_${suit}`);
            makeElement(`${direction}_${suit}_cards`);
        }
    }
    makeElement("valid-pips");
    makeElement("result");
    makeElement("deck-status");
    makeElement("trick-status");
    makeElement("contract-status");
    makeElement("play-bar");
    makeElement("play-hint");
    makeElement("play-score");
    makeElement("board-info");
    makeElement("edit-hands");
    makeElement("result-table-hint");
    const boardInfo = makeElement("board-info");
    boardInfo.hidden = true;
    boardInfo._textContent = "";
    Object.defineProperty(boardInfo, "textContent", {
        get() {
            return this._textContent || "";
        },
        set(value) {
            this._textContent = String(value == null ? "" : value);
        },
        configurable: true,
    });
    makeElement("hand-record").hidden = true;
    makeElement("hand-record-nav");
    makeElement("hand-record-prev");
    makeElement("hand-record-next");
    makeElement("hand-record-label");
    makeElement("hand-record-status");
    makeElement("menubar");
    makeElement("menu-undo").disabled = true;
    makeElement("menu-edit-hands").disabled = true;
    makeElement("menu-import-deals");
    makeElement("menu-save-pbn");
    makeElement("menu-sample-deals");
    const samplePanel = makeElement("menu-sample-deals-panel");
    samplePanel.children = [];
    samplePanel._textContent = "";
    samplePanel.appendChild = function (child) {
        this.children.push(child);
        return child;
    };
    Object.defineProperty(samplePanel, "textContent", {
        get() {
            return this._textContent || "";
        },
        set(value) {
            this._textContent = value;
            if (value === "") {
                this.children = [];
            }
        },
        configurable: true,
    });
    makeElement("dds-about-dialog");
    makeElement("dds-about-body");
    makeElement("dds-about-ok");
    makeElement("faq");
    for (const direction of DIRECTIONS) {
        makeElement(`${direction}-card-count`);
    }

    const rows = [];
    for (let row = 0; row < 5; row++) {
        const cells = [];
        const rowObj = { cells, rowIndex: row };
        for (let column = 0; column < 6; column++) {
            const cell = {
                innerHTML: "",
                className: "",
                cellIndex: column,
                parentElement: rowObj,
                tagName: row === 0 || column === 0 ? "TH" : "TD",
                tabIndex: -1,
                attributes: {},
                setAttribute(name, value) {
                    this.attributes[name] = String(value);
                    if (name === "tabindex") {
                        this.tabIndex = Number(value);
                    }
                },
                getAttribute(name) {
                    return Object.prototype.hasOwnProperty.call(
                        this.attributes,
                        name
                    )
                        ? this.attributes[name]
                        : null;
                },
                classList: {
                    add(name) {
                        const classes = new Set(
                            cell.className.split(/\s+/).filter(Boolean)
                        );
                        classes.add(name);
                        cell.className = [...classes].join(" ");
                    },
                    remove(name) {
                        const classes = new Set(
                            cell.className.split(/\s+/).filter(Boolean)
                        );
                        classes.delete(name);
                        cell.className = [...classes].join(" ");
                    },
                    contains(name) {
                        return cell.className.split(/\s+/).includes(name);
                    },
                },
            };
            cells.push(cell);
        }
        rows.push(rowObj);
    }
    store.set("result-table", {
        rows,
        querySelectorAll(selector) {
            if (selector !== "td") {
                return [];
            }
            const tds = [];
            for (let row = 1; row < rows.length; row++) {
                for (let column = 1; column < rows[row].cells.length; column++) {
                    tds.push(rows[row].cells[column]);
                }
            }
            return tds;
        },
    });

    const body = {
        className: "",
        classList: {
            add(name) {
                const classes = new Set(body.className.split(/\s+/).filter(Boolean));
                classes.add(name);
                body.className = [...classes].join(" ");
            },
            remove(name) {
                const classes = new Set(body.className.split(/\s+/).filter(Boolean));
                classes.delete(name);
                body.className = [...classes].join(" ");
            },
            contains(name) {
                return body.className.split(/\s+/).includes(name);
            },
        },
    };

    const documentRef = {
        activeElement: null,
        // Browsing-context focus: default true so existing tests keep autofocus.
        // Set false to model embedded hosts where activeElement can be set while
        // OS keypresses still go elsewhere (caret would otherwise lie).
        _hasFocus: true,
        hasFocus() {
            return this._hasFocus !== false;
        },
        body,
        addEventListener(type, listener) {
            const typeListeners = listeners.get(type) ?? [];
            typeListeners.push(listener);
            listeners.set(type, typeListeners);
        },
        dispatch(type, event) {
            for (const listener of listeners.get(type) ?? []) {
                listener(event);
            }
        },
        createElement(tagName) {
            const el = {
                tagName: String(tagName).toUpperCase(),
                type: "",
                value: "",
                textContent: "",
                disabled: false,
                selected: false,
                dataset: {},
                attributes: {},
                setAttribute(name, value) {
                    this.attributes[name] = String(value);
                    if (name === "role") {
                        this.role = String(value);
                    }
                },
                getAttribute(name) {
                    return this.attributes[name] ?? null;
                },
            };
            return el;
        },
        querySelector(selector) {
            if (selector === ".menubar") {
                return store.get("menubar") ?? null;
            }
            return null;
        },
        querySelectorAll(selector) {
            if (selector === ".menu-shortcut[data-keys]") {
                return [];
            }
            if (selector === ".menu") {
                return [];
            }
            return [];
        },
        getElementById(id) {
            return store.get(id) ?? null;
        },
        element(id) {
            return store.get(id);
        },
        setActiveElement(id) {
            this.activeElement = store.get(id) ?? null;
        },
        setValue(id, value) {
            store.get(id).value = value;
        },
        values() {
            const out = {};
            for (const [id, element] of store) {
                if (id.includes("_")) {
                    out[id] = element.value;
                }
            }
            return out;
        },
    };
    return documentRef;
}

function runDdsWebScripts(context) {
    runInContext(
        readFileSync(
            findWebJsPath("dds_web_deal_import.js", "DDS_WEB_DEAL_IMPORT_JS"),
            "utf8"
        ),
        context,
        { filename: "dds_web_deal_import.js" }
    );
    runInContext(
        readFileSync(
            findWebJsPath("dds_web_pdf_import.js", "DDS_WEB_PDF_IMPORT_JS"),
            "utf8"
        ),
        context,
        { filename: "dds_web_pdf_import.js" }
    );
    runInContext(
        readFileSync(findWebJsPath("dds_web_core.js", "DDS_WEB_CORE_JS"), "utf8"),
        context,
        { filename: "dds_web_core.js" }
    );
    runInContext(
        readFileSync(
            findWebJsPath("dds_web_solve.js", "DDS_WEB_SOLVE_JS"),
            "utf8"
        ),
        context,
        { filename: "dds_web_solve.js" }
    );
    runInContext(
        readFileSync(findWebJsPath("dds_web_play.js", "DDS_WEB_PLAY_JS"), "utf8"),
        context,
        { filename: "dds_web_play.js" }
    );
    runInContext(
        readFileSync(
            findWebJsPath("dds_web_sample_deals.js", "DDS_WEB_SAMPLE_DEALS_JS"),
            "utf8"
        ),
        context,
        { filename: "dds_web_sample_deals.js" }
    );
    runInContext(
        readFileSync(
            findWebJsPath("dds_web_share_url.js", "DDS_WEB_SHARE_URL_JS"),
            "utf8"
        ),
        context,
        { filename: "dds_web_share_url.js" }
    );
    runInContext(
        readFileSync(findWebJsPath("dds_web.js", "DDS_WEB_JS"), "utf8"),
        context,
        { filename: "dds_web.js" }
    );
}

/** Mock location + history for shareable URL hash tests. */
function createShareUrlLocation(hash = "") {
    const location = {
        hash: hash || "",
        pathname: "/dds_web.html",
        search: "",
        protocol: "http:",
    };
    const replaceStateCalls = [];
    const history = {
        replaceState(_state, _title, url) {
            replaceStateCalls.push(url);
            const next = String(url == null ? "" : url);
            if (next.startsWith("#")) {
                location.hash = next;
            } else if (next === "" || next.startsWith("/")) {
                location.hash = "";
            } else {
                location.hash = "";
            }
        },
    };
    return { location, history, replaceStateCalls };
}

function loadDdsWeb(document, extras = {}) {
    const initialHash =
        extras.location && extras.location.hash != null
            ? extras.location.hash
            : "";
    const shareLoc = createShareUrlLocation(initialHash);
    if (extras.location) {
        Object.assign(shareLoc.location, extras.location);
        // Keep the mutable mock object history.replaceState updates.
        shareLoc.location.hash = extras.location.hash || shareLoc.location.hash;
    }
    const windowListeners = new Map();
    const { location: _ignoredLocation, history: _ignoredHistory, window: extraWindow, ...restExtras } = extras;
    const sandbox = {
        document,
        console,
        Promise,
        Error,
        setTimeout,
        clearTimeout,
        URLSearchParams,
        requestAnimationFrame(cb) {
            return setTimeout(cb, 0);
        },
        performance: {
            now() {
                return 0;
            },
        },
        location: shareLoc.location,
        history: shareLoc.history,
        window: {
            location: shareLoc.location,
            history: shareLoc.history,
            addEventListener(type, listener) {
                const list = windowListeners.get(type) ?? [];
                list.push(listener);
                windowListeners.set(type, list);
            },
            dispatchEvent(type, event) {
                for (const listener of windowListeners.get(type) ?? []) {
                    listener(event || {});
                }
            },
            ...(extraWindow || {}),
        },
        ...restExtras,
    };
    sandbox.replaceStateCalls = shareLoc.replaceStateCalls;
    sandbox.dispatchWindowEvent = (type, event) => {
        sandbox.window.dispatchEvent(type, event);
    };
    const context = createContext(sandbox);
    runDdsWebScripts(context);
    // Existing tests expect hand edits to schedule immediately; debounce is
    // covered by dedicated tests that opt into a non-zero delay.
    if (typeof context.setDealSolveDebounceMs === "function") {
        context.setDealSolveDebounceMs(0);
    }
    // Same for the Computing… grace period: most tests want an immediate solve.
    if (typeof context.setDdTableComputingDelayMs === "function") {
        context.setDdTableComputingDelayMs(0);
    }
    return context;
}

/** Load a sample deal via the File → Sample Deals path. */
function loadSampleDeal(ctx, id) {
    ctx.loadSampleDealById(id);
}

function cardsFromKeys(ctx, keys) {
    return keys.map(ctx.Card.fromKey);
}

function handsFromKeys(ctx, hands) {
    return Object.fromEntries(
        Object.entries(hands).map(([direction, keys]) => [
            direction,
            cardsFromKeys(ctx, keys),
        ])
    );
}

function threeHandsPartScoreDocument() {
    return createMockDocument(THREE_HANDS_PART_SCORE_PBN);
}

test("fieldsFromPbn expands remainCards into suit field values", () => {
    // Arrange / Act
    const fields = fieldsFromPbn(PART_SCORE_PBN);

    // Assert
    assert.equal(fields.north_spades, "AQ85");
    assert.equal(fields.north_hearts, "AK976");
    assert.equal(fields.north_diamonds, "5");
    assert.equal(fields.north_clubs, "J87");
    assert.equal(fields.east_spades, "JT");
    assert.equal(fields.south_hearts, "");
    assert.equal(fields.west_clubs, "T5");
});

test("neswFromPbn returns four dotted holdings for fillFormWithTestData", () => {
    // Arrange / Act
    const nesw = neswFromPbn(PART_SCORE_PBN);

    // Assert
    assert.deepEqual(nesw, [
        "AQ85.AK976.5.J87",
        "JT.QJ5432.Q9.KQ9",
        "972..JT863.A6432",
        "K643.T8.AK742.T5",
    ]);
});

test("fieldsFromPbn accepts void-suit dash and rotated start seat", () => {
    // Arrange / Act
    const fields = fieldsFromPbn("E:JT.-.Q9.KQ9 972..JT863.A6432 K643.T8.AK742.T5 AQ85.AK976.5.J87");

    // Assert: first hand is East; "-" becomes an empty holding.
    assert.equal(fields.east_spades, "JT");
    assert.equal(fields.east_hearts, "");
    assert.equal(fields.north_spades, "AQ85");
});

test("createMockDocument accepts a compact PBN deal string", () => {
    // Arrange / Act
    const document = createMockDocument(PART_SCORE_PBN);

    // Assert
    assert.equal(document.element("north_spades").value, "AQ85");
    assert.equal(document.element("south_hearts").value, "");
    assert.equal(document.element("west_diamonds").value, "AK742");
});

test("Card converts between named suits and compact keys", () => {
    // Arrange / Act
    const ctx = loadDdsWeb(createMockDocument());
    const card = new ctx.Card("hearts", "K");
    const decoded = ctx.Card.fromKey("D2");

    // Assert
    assert.equal(card.suit, "hearts");
    assert.equal(card.pip, "K");
    assert.equal(card.key(), "HK");
    assert.equal(card.toString(), "HK");
    assert.equal(decoded.suit, "diamonds");
    assert.equal(decoded.pip, "2");
});

test("Card.compare sorts cards from ace through deuce", () => {
    // Arrange
    const ctx = loadDdsWeb(createMockDocument());
    const cards = ["S2", "SK", "SA"].map(ctx.Card.fromKey);

    // Act
    cards.sort(ctx.Card.compare);

    // Assert
    assert.deepEqual(cards.map((card) => card.key()), ["SA", "SK", "S2"]);
});

test("cardsToSuitHoldings groups cards by suit name", () => {
    const ctx = loadDdsWeb(createMockDocument());
    // Copy out of the VM realm so deepEqual compares same-realm prototypes.
    const holdings = {
        ...ctx.cardsToSuitHoldings(cardsFromKeys(ctx, ["SA", "SK", "HA", "C2"])),
    };
    assert.deepEqual(holdings, {
        spades: "AK",
        hearts: "A",
        diamonds: "",
        clubs: "2",
    });
});

test("deck status lists suits in S H D C order", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.updateActionButtons();
    const deckStatus = document.element("deck-status").innerHTML;
    const suitIndexes = [
        "<spade-suit>",
        "<heart-suit>",
        "<diamond-suit>",
        "<club-suit>",
    ].map((tag) => deckStatus.indexOf(tag));
    assert.ok(suitIndexes.every((index) => index >= 0));
    assert.deepEqual(
        [...suitIndexes].sort((a, b) => a - b),
        suitIndexes
    );
});

test("deck status puts each suit in its own row wrapper", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);

    // Act
    ctx.updateActionButtons();
    const deckStatus = document.element("deck-status").innerHTML;

    // Assert: four rows, spades on top through clubs at the bottom.
    const rows = [...deckStatus.matchAll(/class="deck-suit-row"/g)];
    assert.equal(rows.length, 4);
    assert.match(
        deckStatus,
        /class="deck-suit-row"[^>]*>\s*<spade-suit>[\s\S]*?<\/spade-suit>[\s\S]*?<\/div>\s*<div class="deck-suit-row"[^>]*>\s*<heart-suit>[\s\S]*?<\/heart-suit>[\s\S]*?<\/div>\s*<div class="deck-suit-row"[^>]*>\s*<diamond-suit>[\s\S]*?<\/diamond-suit>[\s\S]*?<\/div>\s*<div class="deck-suit-row"[^>]*>\s*<club-suit>/
    );
});

test("handsToPbn formats part-score deal", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    loadSampleDeal(ctx, "part_score");
    const pbn = ctx.handsToPbn(ctx.collectHands());
    assert.equal(pbn, PART_SCORE_PBN);
});

test("formatDealPbnText emits a Deal tag for edit-mode hands", () => {
    const ctx = loadDdsWeb(createMockDocument());
    loadSampleDeal(ctx, "part_score");
    const text = ctx.formatDealPbnText({ hands: ctx.collectHands() });
    assert.equal(text, `[Deal "${PART_SCORE_PBN}"]\n`);
});

test("formatDealPbnText includes Declarer Contract and incomplete Play", () => {
    const ctx = loadDdsWeb(createMockDocument());
    loadSampleDeal(ctx, "part_score");
    const text = ctx.formatDealPbnText({
        hands: ctx.collectHands(),
        declarer: "south",
        denomination: "N",
        targetTricks: 9,
        leadSeat: "west",
        history: [
            { seat: "west", key: "HK" },
            { seat: "north", key: "H2" },
            { seat: "east", key: "H9" },
        ],
        absoluteSideTricks: false,
    });
    assert.equal(
        text,
        [
            `[Deal "${PART_SCORE_PBN}"]`,
            '[Declarer "S"]',
            '[Contract "3NT"]',
            '[Play "W"]',
            "HK H2 H9 -",
            "*",
            "",
        ].join("\n")
    );
});

test("formatDealPbnText emits a one-level Contract for sub-game targets", () => {
    const ctx = loadDdsWeb(createMockDocument());
    loadSampleDeal(ctx, "part_score");
    const text = ctx.formatDealPbnText({
        hands: ctx.collectHands(),
        declarer: "south",
        denomination: "H",
        targetTricks: 5,
        leadSeat: "west",
        history: [{ seat: "west", key: "HK" }],
        absoluteSideTricks: false,
    });
    assert.match(text, /\[Contract "1H"\]/);
    assert.match(text, /\[Play "W"\]\nHK - - -\n\*\n/);
});

test("formatDealPbnText uses fixed Play columns when the trick leader changes", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const hands = handsFromKeys(ctx, {
        north: ["H2", "S5"],
        east: ["H9", "SQ"],
        south: ["HA", "SK"],
        west: ["HK", "S2"],
    });
    // Trick 1: West leads hearts and South wins. Trick 2: South leads S.
    const text = ctx.formatDealPbnText({
        hands,
        declarer: "south",
        denomination: "N",
        targetTricks: 9,
        leadSeat: "west",
        history: [
            { seat: "west", key: "HK" },
            { seat: "north", key: "H2" },
            { seat: "east", key: "H9" },
            { seat: "south", key: "HA" },
            { seat: "south", key: "SK" },
            { seat: "west", key: "S2" },
        ],
        absoluteSideTricks: false,
    });
    assert.match(text, /\[Contract "3NT"\]/);
    assert.match(
        text,
        /\[Play "W"\]\nHK H2 H9 HA\nS2 - - SK\n\*\n$/
    );
});

test("formatDealPbnText omits Contract for partial-deal lead mode", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const hands = handsFromKeys(ctx, {
        north: ["SA"],
        east: ["HK"],
        south: ["DQ"],
        west: ["C2"],
    });
    const text = ctx.formatDealPbnText({
        hands,
        declarer: "north",
        denomination: "S",
        targetTricks: 1,
        leadSeat: "north",
        history: [{ seat: "north", key: "SA" }],
        absoluteSideTricks: true,
    });
    assert.match(text, /\[Deal "/);
    assert.match(text, /\[Declarer "N"\]/);
    assert.doesNotMatch(text, /\[Contract /);
    assert.match(text, /\[Play "N"\]\nSA - - -\n\*\n/);
});

test("updateSavePbnMenuEnablement disables when the diagram is empty", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.pageLoad();
    const save = document.element("menu-save-pbn");
    assert.equal(save.disabled, true);
    loadSampleDeal(ctx, "part_score");
    ctx.updateSavePbnMenuEnablement();
    assert.equal(save.disabled, false);
});

test("promptSavePbnFilename returns the chosen name and null on cancel", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const calls = [];
    ctx.prompt = (message, defaultName) => {
        calls.push({ message, defaultName });
        return "custom.pbn";
    };
    assert.equal(ctx.promptSavePbnFilename("deal.pbn"), "custom.pbn");
    assert.deepEqual(calls, [{
        message: "Save PBN as:",
        defaultName: "deal.pbn",
    }]);

    ctx.prompt = () => null;
    assert.equal(ctx.promptSavePbnFilename("deal.pbn"), null);

    ctx.prompt = () => "   ";
    assert.equal(ctx.promptSavePbnFilename("deal.pbn"), null);
});

test("saveDealToPbn prompts with deal.pbn by default", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    const prompts = [];
    ctx.promptSavePbnFilename = (defaultName) => {
        prompts.push(defaultName);
        return defaultName;
    };
    const downloads = [];
    ctx.downloadTextFile = (filename, text) => {
        downloads.push({ filename, text });
    };
    ctx.saveDealToPbn();
    assert.deepEqual(prompts, ["deal.pbn"]);
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].filename, "deal.pbn");
    assert.equal(downloads[0].text, `[Deal "${PART_SCORE_PBN}"]\n`);
});

test("saveDealToPbn prompts with board-N.pbn for a hand-record board", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    ctx.handRecordBoards = [
        { boardNumber: "17", hands: ctx.collectHands() },
    ];
    ctx.handRecordIndex = 0;

    const prompts = [];
    ctx.promptSavePbnFilename = (defaultName) => {
        prompts.push(defaultName);
        return "my-board.pbn";
    };
    const downloads = [];
    ctx.downloadTextFile = (filename, text) => {
        downloads.push({ filename, text });
    };
    ctx.saveDealToPbn();
    assert.deepEqual(prompts, ["board-17.pbn"]);
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].filename, "my-board.pbn");
    assert.equal(downloads[0].text, `[Deal "${PART_SCORE_PBN}"]\n`);
});

test("saveDealToPbn skips download when the filename prompt is cancelled", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    ctx.promptSavePbnFilename = () => null;
    const downloads = [];
    ctx.downloadTextFile = (filename, text) => {
        downloads.push({ filename, text });
    };
    ctx.saveDealToPbn();
    assert.equal(downloads.length, 0);
});

test("saveDealToPbn includes play history while in play mode", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    assert.equal(ctx.startPlay("south", "N", 9), true);
    // Bypass solver badges: append the opening lead directly.
    ctx.appendPlay(ctx.playState, "west", "HT", false);

    ctx.promptSavePbnFilename = (defaultName) => defaultName;
    const downloads = [];
    ctx.downloadTextFile = (filename, text) => {
        downloads.push({ filename, text });
    };
    ctx.saveDealToPbn();
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].filename, "deal.pbn");
    assert.match(downloads[0].text, /\[Declarer "S"\]/);
    assert.match(downloads[0].text, /\[Contract "3NT"\]/);
    assert.match(downloads[0].text, /\[Play "W"\]\nHT - - -\n/);
    assert.match(downloads[0].text, /\*\n$/);
});

test("inputIsValid rejects incomplete deal", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(
        ctx.inputIsValid(handsFromKeys(ctx, {
            north: ["SA"],
            east: [],
            south: [],
            west: [],
        })),
        "Please enter the same number of cards in each hand (1-13)."
    );
});

test("inputIsValid rejects unequal hand lengths", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(
        ctx.inputIsValid(handsFromKeys(ctx, {
            north: ["SA", "SK"],
            east: ["HA"],
            south: ["DA"],
            west: ["CA"],
        })),
        "Please enter the same number of cards in each hand (1-13)."
    );
});

test("inputIsValid accepts equal short hands from 1 to 13", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(
        ctx.inputIsValid(handsFromKeys(ctx, {
            north: ["SA"],
            east: ["HA"],
            south: ["DA"],
            west: ["CA"],
        })),
        ""
    );
    assert.equal(
        ctx.inputIsValid(handsFromKeys(ctx, {
            north: ["SA", "SK", "SQ", "SJ", "ST"],
            east: ["HA", "HK", "HQ", "HJ", "HT"],
            south: ["DA", "DK", "DQ", "DJ", "DT"],
            west: ["CA", "CK", "CQ", "CJ", "CT"],
        })),
        ""
    );
});

test("allHandsHaveEqualCardCounts is true for equal counts 1-13", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(
        ctx.allHandsHaveEqualCardCounts(handsFromKeys(ctx, {
            north: ["SA"],
            east: ["HA"],
            south: ["DA"],
            west: ["CA"],
        })),
        true
    );
    assert.equal(
        ctx.allHandsHaveEqualCardCounts(handsFromKeys(ctx, {
            north: ["SA"],
            east: [],
            south: [],
            west: [],
        })),
        false
    );
    assert.equal(
        ctx.allHandsHaveEqualCardCounts(handsFromKeys(ctx, {
            north: [],
            east: [],
            south: [],
            west: [],
        })),
        false
    );
});

test("inputIsValid rejects invalid pip", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const hands = handsFromKeys(ctx, {
        north: ["S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "ST", "SJ", "SQ", "SK", "SA"],
        east: ["HA", "H2", "H3", "H4", "H5", "H6", "H7", "H8", "H9", "HT", "HJ", "HQ", "HK"],
        south: ["DA", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9", "DT", "DJ", "DQ", "DK"],
        west: ["CA", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9", "CT", "CJ", "CQ", "CK"],
    });
    hands.north[0] = { suit: "spades", pip: "1", key() { return "S1"; } };
    assert.match(ctx.inputIsValid(hands), /^Please use only these pips:/);
});

test("inputIsValid rejects duplicate cards", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const hands = handsFromKeys(ctx, {
        north: ["SA", "SA", "HA", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "ST", "SJ", "SQ"],
        east: ["HA", "H2", "H3", "H4", "H5", "H6", "H7", "H8", "H9", "HT", "HJ", "HQ", "HK"],
        south: ["DA", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9", "DT", "DJ", "DQ", "DK"],
        west: ["CA", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9", "CT", "CJ", "CQ", "CK"],
    });
    const message = ctx.inputIsValid(hands);
    assert.match(message, /^Duplicated card/);
    // Suit glyphs are real DOM text (not CSS :before) for accessibility.
    assert.match(message, /<spade-suit>\u2660<\/spade-suit>A/);
    assert.match(message, /<heart-suit>\u2665<\/heart-suit>A/);
    assert.doesNotMatch(message, /style=['"]color: red['"]/);
    assert.doesNotMatch(message, /&spades;|&hearts;|&diams;|&clubs;/);
});

test("inputIsValid accepts part-score deal", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    loadSampleDeal(ctx, "part_score");
    assert.equal(ctx.inputIsValid(ctx.collectHands()), "");
});

test("collectHands reads suit holdings from inputs", () => {
    const document = createMockDocument({
        north_spades: "AKQ",
        north_hearts: "JT",
        north_diamonds: "987",
        north_clubs: "65432",
        east_spades: "",
        east_hearts: "AKQ",
        east_diamonds: "",
        east_clubs: "JT98765432",
        south_spades: "JT98765432",
        south_hearts: "",
        south_diamonds: "AKQ",
        south_clubs: "",
        west_spades: "",
        west_hearts: "98765432",
        west_diamonds: "JT",
        west_clubs: "AKQ",
    });
    const ctx = loadDdsWeb(document);
    const hands = ctx.collectHands();
    assert.equal(hands.north.length, 13);
    assert.equal(hands.east.length, 13);
    assert.equal(hands.south.length, 13);
    assert.equal(hands.west.length, 13);
    assert.ok(hands.north.some((card) => card.key() === "SA"));
    assert.ok(hands.north.some((card) => card.key() === "SK"));
    assert.ok(hands.east.some((card) => card.key() === "CJ"));
});

test("clearTestData clears all hand inputs", () => {
    const document = createMockDocument({ north_spades: "AKQ", west_clubs: "JT" });
    const ctx = loadDdsWeb(document);
    ctx.clearTestData();
    assert.equal(document.element("north_spades").value, "");
    assert.equal(document.element("west_clubs").value, "");
});

test("rotateClockwise shifts holdings west to north", () => {
    // Markers must be valid pips — rotateClockwise ends in updateActionButtons,
    // which strips non-pip characters.
    const document = createMockDocument();
    const markers = [
        "A", "K", "Q", "J",
        "T", "9", "8", "7",
        "6", "5", "4", "3",
        "2", "AK", "AQ", "AJ",
    ];
    let index = 0;
    for (const direction of DIRECTIONS) {
        for (const suit of SUITS) {
            document.setValue(`${direction}_${suit}`, markers[index]);
            index += 1;
        }
    }
    const ctx = loadDdsWeb(document);
    ctx.rotateClockwise();
    assert.equal(document.element("north_spades").value, "2");
    assert.equal(document.element("north_hearts").value, "AK");
    assert.equal(document.element("north_diamonds").value, "AQ");
    assert.equal(document.element("north_clubs").value, "AJ");
    assert.equal(document.element("east_spades").value, "A");
});

test("loadSampleDeal part_score populates inputs", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    loadSampleDeal(ctx, "part_score");
    assert.equal(document.element("north_spades").value, "AQ85");
    assert.equal(document.element("west_clubs").value, "T5");
});

test("loadSampleDealById loads part_score", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);

    ctx.loadSampleDealById("part_score");

    assert.equal(document.element("north_spades").value, "AQ85");
    assert.equal(document.element("west_clubs").value, "T5");
});

test("loadSampleDealById loads ns_make_7 deal", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);

    ctx.loadSampleDealById("ns_make_7");

    assert.equal(document.element("north_spades").value, "AKQJ");
});

test("loadSampleDealById loads everyone_makes_3N deal", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);

    ctx.loadSampleDealById("everyone_makes_3N");

    assert.equal(document.element("north_spades").value, "QT9");
});

test("loadSampleDealById ignores unknown ids", () => {
    const document = createMockDocument({ north_spades: "AK" });
    const ctx = loadDdsWeb(document);

    ctx.loadSampleDealById("");
    ctx.loadSampleDealById("nope");

    assert.equal(document.element("north_spades").value, "AK");
});

test("loadSampleDealById can reload the same sample after an edit", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.loadSampleDealById("part_score");
    assert.equal(document.element("north_spades").value, "AQ85");

    document.element("north_spades").value = "A";
    ctx.loadSampleDealById("part_score");

    assert.equal(document.element("north_spades").value, "AQ85");
});

test("fillFormWithTestData does not require a double-dummy button", async () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    let refreshed = 0;
    ctx.refreshDdTable = () => {
        refreshed += 1;
    };

    // Act
    loadSampleDeal(ctx, "part_score");
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Assert: loading a complete deal auto-refreshes the table (no button to focus).
    assert.equal(refreshed, 1);
    assert.equal(ctx.inputIsValid(ctx.collectHands()), "");
});

test("page has no double-dummy button", () => {
    // Arrange
    const here = dirname(fileURLToPath(import.meta.url));
    const html = readFileSync(join(here, "..", "dds_web.html"), "utf8");
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");

    // Assert
    assert.doesNotMatch(html, /double-dummy-it/);
    assert.doesNotMatch(html, /Double-dummy it!/);
    assert.doesNotMatch(css, /#double-dummy-it/);
});

test("withTimeout rejects when the promise never settles", async () => {
    await assert.rejects(
        () => withTimeout(new Promise(() => {}), 20, "timed out waiting"),
        /timed out waiting/
    );
});

test("withTimeout propagates rejection from the wrapped promise", async () => {
    await assert.rejects(
        () => withTimeout(Promise.reject(new Error("lead failed")), 1000, "timed out"),
        /lead failed/
    );
});

test("updateActionButtons finishes dd table before play-position refresh", async () => {
    // Arrange: a selected contract must not race CalcDDtable vs SolveBoard.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const order = [];
    const southNt = document.element("result-table").rows[3].cells[5];
    southNt.innerHTML = "6";
    southNt.textContent = "6";

    ctx.refreshDdTable = async () => {
        order.push("dd-start");
        await new Promise((resolve) => setTimeout(resolve, 30));
        order.push("dd-end");
    };
    ctx.refreshPlayTricks = async () => {
        order.push("play");
    };

    loadSampleDeal(ctx, "part_score");
    // Drain fillForm's auto-solve so a late dd-end cannot land after we clear.
    await ctx.scheduleDealSolve();
    order.length = 0;

    const playDone = new Promise((resolve, reject) => {
        const refreshPlay = ctx.refreshPlayTricks;
        ctx.refreshPlayTricks = async () => {
            try {
                await refreshPlay();
                resolve();
            } catch (err) {
                reject(err);
            }
        };
    });

    ctx.handleResultTableClick({
        target: {
            closest() {
                return southNt;
            },
        },
    });
    await withTimeout(
        playDone,
        1000,
        "timed out waiting for refreshPlayTricks"
    );

    // Assert: contract click runs DD then play scores in one job.
    assert.deepEqual(order, ["dd-start", "dd-end", "play"]);
});

test("contract selection waits for an in-flight dd table before play refresh", async () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const order = [];
    const southNt = document.element("result-table").rows[3].cells[5];
    southNt.innerHTML = "6";
    southNt.textContent = "6";

    ctx.refreshDdTable = async () => {
        order.push("dd-start");
        await new Promise((resolve) => setTimeout(resolve, 40));
        order.push("dd-end");
    };
    ctx.refreshPlayTricks = async () => {
        order.push("play");
    };

    // Act: start auto-solve, then select a contract before it finishes.
    loadSampleDeal(ctx, "part_score");
    ctx.handleResultTableClick({
        target: {
            closest() {
                return southNt;
            },
        },
    });
    await new Promise((resolve) => setTimeout(resolve, 120));

    // Assert: coalesced jobs still run DD before play; obsolete jobs no-op.
    assert.ok(order.indexOf("dd-start") >= 0);
    assert.ok(order.indexOf("dd-end") >= 0);
    assert.equal(order[order.length - 1], "play");
    assert.ok(order.lastIndexOf("dd-end") < order.lastIndexOf("play"));
});

test("rapid scheduleDealSolve coalesces to one trailing play refresh", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    let play = 0;
    let dd = 0;
    const southNt = document.element("result-table").rows[3].cells[5];
    southNt.innerHTML = "6";
    southNt.textContent = "6";

    ctx.refreshDdTable = async () => {
        dd += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
    };
    ctx.refreshPlayTricks = async () => {
        play += 1;
    };

    loadSampleDeal(ctx, "part_score");
    ctx.handleResultTableClick({
        target: {
            closest() {
                return southNt;
            },
        },
    });
    ctx.scheduleDealSolve();
    ctx.scheduleDealSolve();
    await new Promise((resolve) => setTimeout(resolve, 120));

    assert.equal(play, 1);
    assert.ok(dd >= 1);
});

test("rapid scheduleDealSolve does not enqueue one queue job per call", async () => {
    // Arrange: block the first DD solve so later schedules land while a job runs.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    let enqueued = 0;
    const realEnqueue = ctx.enqueueSolve;
    ctx.enqueueSolve = (task) => {
        enqueued += 1;
        return realEnqueue(task);
    };

    let releaseDd;
    let ddRuns = 0;
    ctx.refreshDdTable = () => {
        ddRuns += 1;
        return new Promise((resolve) => {
            releaseDd = resolve;
        });
    };
    ctx.refreshOpeningLeadTricks = async () => {};

    // fillForm → updateActionButtons → scheduleDealSolve (one queue job).
    loadSampleDeal(ctx, "part_score");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(enqueued, 1);
    assert.equal(ddRuns, 1);
    const enqueuedWhileBlocked = enqueued;

    // Act: contract click + many schedules while that job is in flight.
    ctx.handleResultTableClick({
        target: {
            closest() {
                return document.element("result-table").rows[3].cells[5];
            },
        },
    });
    for (let i = 0; i < 20; i++) {
        ctx.scheduleDealSolve();
    }

    // Assert: no additional promise-chain entries for the burst.
    assert.equal(enqueued, enqueuedWhileBlocked);

    releaseDd();
    await new Promise((resolve) => setTimeout(resolve, 40));
    // Trailing epoch may re-run work inside the same job, but still one enqueue.
    assert.equal(enqueued, enqueuedWhileBlocked);
    assert.ok(ddRuns >= 2);
});

test("subsequent edits of a still-complete deal are debounced", async () => {
    // Arrange: complete deal; reordering pips keeps the deal complete so each
    // keystroke would otherwise schedule a solve immediately.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.setDealSolveDebounceMs(50);
    let ddRuns = 0;
    ctx.refreshDdTable = async () => {
        ddRuns += 1;
    };
    loadSampleDeal(ctx, "part_score");
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(ddRuns, 1);
    ddRuns = 0;

    // Act: burst of still-complete edits (reorder South's spade holding).
    document.setValue("south_spades", "927");
    ctx.updateActionButtons(document.element("south_spades"));
    document.setValue("south_spades", "279");
    ctx.updateActionButtons(document.element("south_spades"));
    document.setValue("south_spades", "972");
    ctx.updateActionButtons(document.element("south_spades"));

    // Assert: no solve until the debounce window elapses, then one trailing run.
    assert.equal(ddRuns, 0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(ddRuns, 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(ddRuns, 1);
});

test("scheduleDealSolveDebounced does not return an awaitable for the trailing solve", () => {
    // Arrange: non-zero debounce so the timer path is used (not the sync fallback).
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.setDealSolveDebounceMs(200);
    ctx.refreshDdTable = async () => {};

    // Act
    const returned = ctx.scheduleDealSolveDebounced();

    // Assert: callers must not treat the return as "debounced work finished".
    assert.equal(returned, undefined);
});

test("disabling debounce cancels a pending debounced solve", async () => {
    // Arrange: complete deal with a pending trailing hand-edit solve.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.setDealSolveDebounceMs(100);
    let ddRuns = 0;
    ctx.refreshDdTable = async () => {
        ddRuns += 1;
    };
    loadSampleDeal(ctx, "part_score");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(ddRuns, 1);
    ddRuns = 0;

    document.setValue("south_spades", "927");
    ctx.updateActionButtons(document.element("south_spades"));
    assert.equal(ddRuns, 0);

    // Act: disable debounce while the timer is still pending.
    ctx.setDealSolveDebounceMs(0);

    // Assert: the previously scheduled trailing solve must not fire.
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(ddRuns, 0);
});

test("contract selection still schedules a deal solve immediately", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.setDealSolveDebounceMs(200);
    let ddRuns = 0;
    ctx.refreshDdTable = async () => {
        ddRuns += 1;
    };
    loadSampleDeal(ctx, "part_score");
    // fillForm completes the deal, which schedules immediately (not debounced).
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(ddRuns, 1);
    ddRuns = 0;

    ctx.handleResultTableClick({
        target: {
            closest() {
                return document.element("result-table").rows[3].cells[5];
            },
        },
    });

    // Contract click must not wait for the hand-edit debounce.
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(ddRuns, 1);
});

test("fourth-hand auto-fill schedules a solve immediately despite debounce", async () => {
    // Arrange: three complete hands; completing the third triggers auto-fill.
    const document = threeHandsPartScoreDocument();
    const ctx = loadDdsWeb(document);
    ctx.setDealSolveDebounceMs(200);
    let ddRuns = 0;
    ctx.refreshDdTable = async () => {
        ddRuns += 1;
    };

    // Act
    ctx.updateActionButtons();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Assert: West is filled and the DD solve does not wait for debounce.
    assert.equal(document.element("west_spades").value, "K643");
    assert.equal(ddRuns, 1);
});

test("completing the fourth hand manually schedules a solve immediately", async () => {
    // Arrange: South is one card short of a complete deal.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.setDealSolveDebounceMs(200);
    loadSampleDeal(ctx, "part_score");
    await new Promise((resolve) => setTimeout(resolve, 250));

    document.setValue("south_spades", "97"); // was 972; now 12 cards in South
    ctx.updateActionButtons(document.element("south_spades"));
    await new Promise((resolve) => setTimeout(resolve, 250));

    let ddRuns = 0;
    ctx.refreshDdTable = async () => {
        ddRuns += 1;
    };

    // Act: type the final pip that restores 13 cards.
    document.setValue("south_spades", "972");
    ctx.updateActionButtons(document.element("south_spades"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Assert
    assert.equal(ddRuns, 1);
});

test("breaking a complete deal clears DD results immediately despite debounce", async () => {
    // Arrange: complete deal with populated results; deleting a card must not
    // leave stale DD numerals visible for the debounce window.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.setDealSolveDebounceMs(200);
    loadSampleDeal(ctx, "part_score");
    await new Promise((resolve) => setTimeout(resolve, 250));

    document.element("result").innerHTML = "Solved in 12 ms.";
    document.element("result-table").innerHTML =
        "<tr><td>N</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td></tr>";

    let ddRuns = 0;
    ctx.refreshDdTable = async () => {
        ddRuns += 1;
        // Mirror production: incomplete deals clear immediately.
        document.element("result").innerHTML = "";
        document.element("result-table").innerHTML = "";
    };

    // Act: remove a card so the deal is no longer complete.
    document.setValue("south_spades", "97");
    ctx.updateActionButtons(document.element("south_spades"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Assert: clear path runs now, not after the debounce delay.
    assert.equal(ddRuns, 1);
    assert.equal(document.element("result").innerHTML, "");
    assert.equal(document.element("result-table").innerHTML, "");
});

test("edits that keep the deal incomplete refresh immediately despite debounce", async () => {
    // Arrange: incomplete deal; clear/error updates are cheap (no WASM) and
    // must stay responsive so validation/status does not linger.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.setDealSolveDebounceMs(200);
    let ddRuns = 0;
    ctx.refreshDdTable = async () => {
        ddRuns += 1;
    };

    document.setValue("north_spades", "A");
    ctx.updateActionButtons(document.element("north_spades"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(ddRuns, 1);
    ddRuns = 0;

    // Act: another still-incomplete edit.
    document.setValue("north_spades", "AK");
    ctx.updateActionButtons(document.element("north_spades"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Assert: not deferred by the hand-edit debounce window.
    assert.equal(ddRuns, 1);
});

test("pageLoad shows valid pips", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.pageLoad();
    assert.equal(document.element("valid-pips").innerHTML, "AKQJT98765432");
});

test("loadDdsModule rejects missing wasm globals", async () => {
    const ctx = loadDdsWeb(createMockDocument());
    await assert.rejects(
        () => ctx.loadDdsModule(),
        /WASM module not found/
    );
});

test("wasmSolveEnvironmentError explains file:// cannot load WASM workers", () => {
    // Arrange: browser opened as a local file (origin null).
    const sandbox = {
        document: createMockDocument(),
        console,
        Promise,
        Error,
        setTimeout,
        location: { protocol: "file:" },
    };
    const context = createContext(sandbox);
    runDdsWebScripts(context);

    // Act / Assert
    assert.match(
        context.wasmSolveEnvironmentError(),
        /python3 web\/serve_web\.py/
    );
});

test("wasmSolveEnvironmentError explains missing SharedArrayBuffer headers", () => {
    // Arrange: HTTPS page without cross-origin isolation (no SAB).
    const sandbox = {
        document: createMockDocument(),
        console,
        Promise,
        Error,
        setTimeout,
        location: { protocol: "https:" },
        SharedArrayBuffer: undefined,
    };
    const context = createContext(sandbox);
    runDdsWebScripts(context);

    // Act
    const message = context.wasmSolveEnvironmentError();

    // Assert: name the headers so any host can be fixed.
    assert.match(message, /SharedArrayBuffer/);
    assert.match(message, /Cross-Origin-Opener-Policy:\s*same-origin/);
    assert.match(message, /Cross-Origin-Embedder-Policy:\s*require-corp/);
});

test("wasmSolveEnvironmentError is null in non-browser sandboxes", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(ctx.wasmSolveEnvironmentError(), null);
});

test("sample deals live in dds_web_sample_deals.js not dds_web.js", () => {
    // Arrange
    const samples = readFileSync(
        findWebJsPath("dds_web_sample_deals.js", "DDS_WEB_SAMPLE_DEALS_JS"),
        "utf8"
    );
    const app = readFileSync(findWebJsPath("dds_web.js", "DDS_WEB_JS"), "utf8");

    // Assert: the sample-deals file is data only; the menu loader is UI glue.
    assert.match(samples, /SAMPLE_DEALS/);
    assert.match(samples, /AQ85\.AK976\.5\.J87/);
    assert.match(samples, /AKQJ\.AKQJ\.T98\.T9/);
    assert.match(samples, /QT9\.A8765432\.KJ\./);
    assert.doesNotMatch(samples, /loadSampleDealById/);
    assert.doesNotMatch(samples, /fillFormWithTestData/);
    assert.doesNotMatch(app, /AQ85\.AK976\.5\.J87/);
    assert.match(app, /loadSampleDealById/);
    assert.match(app, /SAMPLE_DEALS/);
});

test("pageLoad fills Sample Deals submenu from SAMPLE_DEALS", () => {
    const document = createMockDocument();
    const panel = document.element("menu-sample-deals-panel");
    const ctx = loadDdsWeb(document);

    ctx.pageLoad();

    const ids = Object.keys(ctx.SAMPLE_DEALS);
    assert.equal(panel.children.length, ids.length);
    for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const item = panel.children[i];
        assert.equal(item.dataset.sampleId, id);
        assert.equal(item.textContent, ctx.SAMPLE_DEALS[id].name);
        assert.equal(item.role || item.attributes.role, "menuitem");
        assert.equal(item.getAttribute("tabindex"), "-1");
    }
});

test("focusAdjacentMenubarItem uses roving tabindex inside a panel", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const panel = {
        querySelectorAll() {
            return items;
        },
    };
    const items = ["a", "b", "c"].map((id) => ({
        id,
        disabled: false,
        attributes: { tabindex: "-1" },
        setAttribute(name, value) {
            this.attributes[name] = String(value);
        },
        getAttribute(name) {
            return Object.prototype.hasOwnProperty.call(this.attributes, name)
                ? this.attributes[name]
                : null;
        },
        closest() {
            return null;
        },
        focus() {
            document.activeElement = this;
        },
    }));

    ctx.focusAdjacentMenubarItem(panel, items[0], 1);

    assert.equal(document.activeElement, items[1]);
    assert.equal(items[0].getAttribute("tabindex"), "-1");
    assert.equal(items[1].getAttribute("tabindex"), "0");
    assert.equal(items[2].getAttribute("tabindex"), "-1");
});

test("SAMPLE_DEALS entries have name and PBN deal string", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const expected = {
        "ns_make_7": "NS make 7",
        "everyone_makes_3N": "Everyone makes 3N",
        "part_score": "Part-score",
    };

    for (const [id, name] of Object.entries(expected)) {
        const deal = ctx.SAMPLE_DEALS[id];
        assert.equal(typeof deal, "object");
        assert.equal(deal.name, name);
        assert.equal(typeof deal.pbn, "string");
        assert.match(deal.pbn, /^N:/);
        assert.equal(deal.hands, undefined);
        const parsed = ctx.parseFirstDealFromText(`[Deal "${deal.pbn}"]`);
        assert.equal(typeof parsed.north, "string");
        assert.equal(typeof parsed.east, "string");
        assert.equal(typeof parsed.south, "string");
        assert.equal(typeof parsed.west, "string");
    }
});

test("loadSampleDeal ns_make_7 populates inputs", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    loadSampleDeal(ctx, "ns_make_7");
    assert.equal(document.element("north_spades").value, "AKQJ");
    assert.equal(document.element("east_clubs").value, "432");
    assert.equal(ctx.inputIsValid(ctx.collectHands()), "");
});

test("loadSampleDeal everyone_makes_3N populates inputs", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    loadSampleDeal(ctx, "everyone_makes_3N");
    assert.equal(document.element("north_hearts").value, "A8765432");
    assert.equal(document.element("west_spades").value, "");
    assert.equal(ctx.inputIsValid(ctx.collectHands()), "");
});

test("fourthHandFillState accepts three full hands and one empty", () => {
    const document = threeHandsPartScoreDocument();
    const ctx = loadDdsWeb(document);
    const state = ctx.fourthHandFillState(ctx.collectHands());
    assert.equal(state.canFill, true);
    assert.equal(state.emptyHand, "west");
});

test("fourthHandFillState rejects partial fourth hand", () => {
    const document = threeHandsPartScoreDocument();
    document.setValue("west_spades", "K");
    const ctx = loadDdsWeb(document);
    assert.equal(ctx.fourthHandFillState(ctx.collectHands()).canFill, false);
});

test("fourthHandFillState rejects a duplicate card across three full hands", () => {
    // Arrange: keep all three hands at 13 cards but duplicate D9 (east & north).
    const document = threeHandsPartScoreDocument();
    document.setValue("north_diamonds", "9");
    const ctx = loadDdsWeb(document);

    // Act
    const state = ctx.fourthHandFillState(ctx.collectHands());

    // Assert: 39 slots yield only 38 distinct cards, so the deal is not fillable.
    assert.equal(state.canFill, false);
});

test("fourthHandFillState rejects a non-bridge pip among three full hands", () => {
    // Arrange: three full hands and one empty, then inject an invalid pip.
    const document = threeHandsPartScoreDocument();
    const ctx = loadDdsWeb(document);
    const hands = ctx.collectHands();
    hands.north[12] = { suit: "clubs", pip: "X", key() { return "CX"; } };

    // Act
    const state = ctx.fourthHandFillState(hands);

    // Assert: invalid pips must not be treated as used cards for auto-fill.
    assert.equal(state.canFill, false);
});

test("fourthHandFillState rejects a missing card object among three full hands", () => {
    // Arrange: three full hands and one empty, then corrupt one card entry.
    const document = threeHandsPartScoreDocument();
    const ctx = loadDdsWeb(document);
    const hands = ctx.collectHands();
    hands.north[0] = null;

    // Act / Assert
    assert.equal(ctx.fourthHandFillState(hands).canFill, false);
});

test("sanitizeSuitHolding keeps only bridge pips and uppercases them", () => {
    const ctx = loadDdsWeb(createMockDocument());

    assert.equal(ctx.sanitizeSuitHolding("akq"), "AKQ");
    assert.equal(ctx.sanitizeSuitHolding("t9"), "T9");
    assert.equal(ctx.sanitizeSuitHolding("AKx!7x"), "AK7");
    assert.equal(ctx.sanitizeSuitHolding("QA2"), "AQ2");
    assert.equal(ctx.sanitizeSuitHolding("\"&<>'"), "");
    assert.equal(ctx.sanitizeSuitHolding(""), "");
    assert.equal(ctx.sanitizeSuitHolding(null), "");
});

test("sanitizeSuitHolding drops duplicate pips within a suit", () => {
    const ctx = loadDdsWeb(createMockDocument());

    assert.equal(ctx.sanitizeSuitHolding("AA"), "A");
    assert.equal(ctx.sanitizeSuitHolding("AKA"), "AK");
    assert.equal(ctx.sanitizeSuitHolding("aKa"), "AK");
    assert.equal(ctx.sanitizeSuitHolding("AKQJT98765432A"), "AKQJT98765432");
});

test("suitHoldingHasIllegalChars is true when any non-pip is present", () => {
    const ctx = loadDdsWeb(createMockDocument());

    assert.equal(ctx.suitHoldingHasIllegalChars("AKQ"), false);
    assert.equal(ctx.suitHoldingHasIllegalChars("akq"), false);
    assert.equal(ctx.suitHoldingHasIllegalChars("AKx"), true);
    assert.equal(ctx.suitHoldingHasIllegalChars("!"), true);
    assert.equal(ctx.suitHoldingHasIllegalChars(""), false);
    assert.equal(ctx.suitHoldingHasIllegalChars(null), false);
});

test("handleHandSuitInput beeps when the user enters a non-pip character", () => {
    const document = createMockDocument({ north_spades: "AK" });
    const ctx = loadDdsWeb(document);
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const input = document.element("north_spades");

    // Act: type an illegal character (as the browser would leave it before sanitize).
    input.value = "AKx";
    ctx.handleHandSuitInput({ target: input });

    // Assert
    assert.equal(beeps, 1);
    assert.equal(input.value, "AK");
});

test("handleHandSuitInput does not beep for lowercase legal pips", () => {
    const document = createMockDocument({ north_spades: "" });
    const ctx = loadDdsWeb(document);
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const input = document.element("north_spades");

    input.value = "akq";
    ctx.handleHandSuitInput({ target: input });

    assert.equal(beeps, 0);
    assert.equal(input.value, "AKQ");
});

test("handleHandSuitInput rejects a duplicate pip within the same suit", () => {
    const document = createMockDocument({ north_spades: "A" });
    const ctx = loadDdsWeb(document);
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const input = document.element("north_spades");

    input.value = "AA";
    ctx.handleHandSuitInput({ target: input });

    assert.equal(beeps, 1);
    assert.equal(input.value, "A");
});

test("handleHandSuitInput moves a card typed from another hand", () => {
    const document = createMockDocument({
        north_spades: "A",
        east_spades: "",
    });
    const ctx = loadDdsWeb(document);
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const east = document.element("east_spades");

    east.value = "A";
    ctx.handleHandSuitInput({ target: east });

    assert.equal(beeps, 0);
    assert.equal(document.element("north_spades").value, "");
    assert.equal(east.value, "A");
});

test("handleHandSuitInput rejects typing that would take a hand over 13 cards", () => {
    const document = createMockDocument({
        north_spades: "AKQJT98765432",
        north_hearts: "",
    });
    const ctx = loadDdsWeb(document);
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const hearts = document.element("north_hearts");

    hearts.value = "A";
    ctx.handleHandSuitInput({ target: hearts });

    assert.equal(beeps, 1);
    assert.equal(document.element("north_spades").value, "AKQJT98765432");
    assert.equal(hearts.value, "");
    assert.equal(document.element("north-card-count").hidden, true);
});

test("handleHandSuitInput does not steal when the typed hand is already full", () => {
    const document = createMockDocument({
        north_spades: "AKQJT98765432",
        north_hearts: "",
        east_hearts: "A",
    });
    const ctx = loadDdsWeb(document);
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const hearts = document.element("north_hearts");

    hearts.value = "A";
    ctx.handleHandSuitInput({ target: hearts });

    assert.equal(beeps, 1);
    assert.equal(hearts.value, "");
    assert.equal(document.element("east_hearts").value, "A");
});

test("handleHandSuitInput rejects adding a card that would replace another on a full hand", () => {
    const document = createMockDocument({
        north_spades: "AKQJT98765",
        north_hearts: "QJT",
    });
    const ctx = loadDdsWeb(document);
    ctx.updateActionButtons();
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const hearts = document.element("north_hearts");

    // At 13 cards, typing A must not displace T (high-rank clamp).
    hearts.value = "QJTA";
    ctx.handleHandSuitInput({ target: hearts });

    assert.equal(beeps, 1);
    assert.equal(hearts.value, "QJT");
    assert.equal(document.element("north_spades").value, "AKQJT98765");
});

test("handleHandSuitInput rejects switching pips on a full hand without changing count", () => {
    const document = createMockDocument({
        north_spades: "AKQJT98765",
        north_hearts: "QJT",
    });
    const ctx = loadDdsWeb(document);
    ctx.updateActionButtons();
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const hearts = document.element("north_hearts");

    hearts.value = "AJT";
    ctx.handleHandSuitInput({ target: hearts });

    assert.equal(beeps, 1);
    assert.equal(hearts.value, "QJT");
});

test("handleHandSuitInput allows deleting a card from a full hand", () => {
    const document = createMockDocument({
        north_spades: "AKQJT98765",
        north_hearts: "QJT",
    });
    const ctx = loadDdsWeb(document);
    ctx.updateActionButtons();
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const hearts = document.element("north_hearts");

    hearts.value = "QJ";
    ctx.handleHandSuitInput({ target: hearts });

    assert.equal(beeps, 0);
    assert.equal(hearts.value, "QJ");
});

test("handleHandSuitInput accepts typing that fills a hand to exactly 13 cards", () => {
    const document = createMockDocument({
        north_spades: "AKQJT9876543",
        north_hearts: "",
    });
    const ctx = loadDdsWeb(document);
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const hearts = document.element("north_hearts");

    hearts.value = "A";
    ctx.handleHandSuitInput({ target: hearts });

    assert.equal(beeps, 0);
    assert.equal(hearts.value, "A");
    assert.equal(document.element("north-card-count").hidden, true);
});

test("handleHandSuitInput keeps only cards that fit when pasting past 13", () => {
    const document = createMockDocument({
        north_spades: "AKQJT98765",
        north_hearts: "",
    });
    const ctx = loadDdsWeb(document);
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const hearts = document.element("north_hearts");

    // 10 spades already; only three hearts may be kept.
    hearts.value = "AKQJ";
    ctx.handleHandSuitInput({ target: hearts });

    assert.equal(beeps, 1);
    assert.equal(hearts.value, "AKQ");
});

test("handleHandSuitInput moves only kept pips when pasting from another hand past the limit", () => {
    const document = createMockDocument({
        north_spades: "AKQJT98765",
        east_hearts: "AKQJ",
        north_hearts: "",
    });
    const ctx = loadDdsWeb(document);
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const hearts = document.element("north_hearts");

    // 10 spades already; only three hearts fit. Steal AKQ, leave J on east.
    hearts.value = "AKQJ";
    ctx.handleHandSuitInput({ target: hearts });

    assert.equal(beeps, 1);
    assert.equal(hearts.value, "AKQ");
    assert.equal(document.element("east_hearts").value, "J");
});

test("handleHandSuitInput moves typed pips out of another hand and keeps the rest", () => {
    const document = createMockDocument({
        east_spades: "AK",
        north_spades: "",
    });
    const ctx = loadDdsWeb(document);
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    const north = document.element("north_spades");

    north.value = "AQ";
    ctx.handleHandSuitInput({ target: north });

    assert.equal(beeps, 0);
    assert.equal(document.element("east_spades").value, "K");
    assert.equal(north.value, "AQ");
});

test("pageLoad wires suit inputs to handleHandSuitInput", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    let beeps = 0;
    ctx.playIllegalInputBeep = () => {
        beeps += 1;
    };
    ctx.pageLoad();

    const input = document.element("north_spades");
    input.value = "X";
    input.dispatch("input", { target: input });

    assert.equal(beeps, 1);
    assert.equal(input.value, "");
});

test("updateActionButtons strips non-pip characters from suit inputs", () => {
    const document = createMockDocument({ north_spades: "AKx7" });
    const ctx = loadDdsWeb(document);

    ctx.updateActionButtons();

    assert.equal(document.element("north_spades").value, "AK7");
});

test("updateActionButtons uppercases lowercase pips in suit inputs", () => {
    const document = createMockDocument({ east_hearts: "kq" });
    const ctx = loadDdsWeb(document);

    ctx.updateActionButtons();

    assert.equal(document.element("east_hearts").value, "KQ");
});

test("updateActionButtons strips a non-bridge pip and does not auto-fill", async () => {
    // Arrange: three full hands, but north clubs has an invalid pip (X).
    const document = threeHandsPartScoreDocument();
    document.setValue("north_clubs", "J8X");
    const ctx = loadDdsWeb(document);
    let refreshed = 0;
    ctx.refreshDdTable = () => {
        refreshed += 1;
    };

    // Act
    ctx.updateActionButtons();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Assert: X is removed (north incomplete) and the fourth hand stays empty.
    assert.equal(document.element("north_clubs").value, "J8");
    assert.equal(document.element("west_spades").value, "");
    assert.equal(document.element("west_hearts").value, "");
    assert.equal(document.element("west_diamonds").value, "");
    assert.equal(document.element("west_clubs").value, "");
    assert.equal(refreshed, 1);
});

test("updateActionButtons auto-fills the fourth hand for three complete hands", async () => {
    const document = threeHandsPartScoreDocument();
    const ctx = loadDdsWeb(document);
    let refreshed = 0;
    ctx.refreshDdTable = () => {
        refreshed += 1;
    };
    ctx.updateActionButtons();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.element("west_spades").value, "K643");
    assert.equal(document.element("west_hearts").value, "T8");
    assert.equal(document.element("west_diamonds").value, "AK742");
    assert.equal(document.element("west_clubs").value, "T5");
    assert.equal(ctx.inputIsValid(ctx.collectHands()), "");
    assert.equal(refreshed, 1);
});

test("updateActionButtons does not auto-fill with a partial fourth hand", async () => {
    const document = threeHandsPartScoreDocument();
    document.setValue("west_spades", "K");
    const ctx = loadDdsWeb(document);
    let refreshed = 0;
    ctx.refreshDdTable = () => {
        refreshed += 1;
    };
    ctx.updateActionButtons();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.element("west_spades").value, "K");
    assert.equal(document.element("west_hearts").value, "");
    assert.equal(refreshed, 1);
});

test("updateActionButtons auto-solves when every hand has 13 cards", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    let refreshed = 0;
    ctx.refreshDdTable = () => {
        refreshed += 1;
    };
    loadSampleDeal(ctx, "part_score");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(refreshed, 1);
});

test("hand edit exits play and clears play badges", async () => {
    // Arrange: play mode with badges, then edit a holding (exits play).
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.refreshDdTable = async () => {};

    let playCalls = 0;
    ctx.solvePlayPosition = () => {
        playCalls += 1;
        return Promise.resolve({ SK: 0, HA: -1 });
    };

    loadSampleDeal(ctx, "part_score");
    const cell = document.element("result-table").rows[3].cells[5]; // South / NT
    cell.innerHTML = "6";
    cell.textContent = "6";
    ctx.handleResultTableClick({
        target: {
            closest() {
                return cell;
            },
        },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(ctx.isPlayMode(), true);
    assert.match(
        document.element("west_spades_cards").innerHTML,
        /hand-card-tricks/
    );

    // Act: edit a holding — deal entry changes leave play mode.
    document.element("north_spades").value = "AQ8";
    ctx.updateActionButtons();
    // Play mode locks inputs; simulate Edit hands then edit.
    ctx.exitPlay();
    document.element("north_spades").value = "AQ8";
    ctx.updateActionButtons();

    // Assert: play badges are gone after exiting play.
    assert.equal(ctx.isPlayMode(), false);
    assert.doesNotMatch(
        document.element("west_spades_cards").innerHTML,
        /hand-card-tricks/
    );
    assert.doesNotMatch(
        document.element("west_hearts_cards").innerHTML,
        /hand-card-tricks/
    );
    assert.ok(playCalls >= 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
});

test("updateActionButtons refreshes the table state for incomplete deals", async () => {
    const document = createMockDocument({ north_spades: "AKQ" });
    const ctx = loadDdsWeb(document);
    let refreshed = 0;
    ctx.refreshDdTable = () => {
        refreshed += 1;
    };
    ctx.updateActionButtons();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(refreshed, 1);
});

test("refreshDdTable clears the results table when the deal is incomplete", () => {
    // Arrange
    const document = createMockDocument({ north_spades: "AKQ" });
    const ctx = loadDdsWeb(document);
    const cell = document.element("result-table").rows[1].cells[1];
    cell.innerHTML = "9";
    document.element("result").innerHTML = "stale";

    // Act
    ctx.refreshDdTable();

    // Assert
    assert.equal(cell.innerHTML, "");
    assert.equal(document.element("result").innerHTML, "");
});

test("refreshDdTable solves when all hands have the same short card count", async () => {
    // Arrange: one card each is a legal DDS position (equal counts, not only 13).
    let ccallCount = 0;
    const document = createMockDocument({
        north_spades: "A",
        east_hearts: "A",
        south_diamonds: "A",
        west_clubs: "A",
    });
    const ctx = loadDdsWeb(document);
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall() {
            ccallCount += 1;
            return 1;
        },
        getValue() {
            return 1;
        },
    });

    // Act
    await ctx.refreshDdTable();

    // Assert
    assert.equal(ccallCount, 1);
    assert.match(document.element("result").innerHTML, /^Solved in \d+ ms\.$/);
});

test("ddMatrixCellTricks shows seat-on-lead tricks for partial deals", () => {
    // CalcDDtable stores tricks for the declaring side with LHO on lead.
    // For a partial deal the matrix row is the leader; invert via RHO declarer.
    const ctx = loadDdsWeb(createMockDocument());
    // Asymmetric declarer tricks so on-lead ≠ declarer for the same seat.
    // N/E/S/W = 4,2,3,2 with 5 tricks left.
    const declarer = [4, 2, 3, 2];

    assert.equal(
        ctx.ddMatrixCellTricks({
            seatHand: 0, // North on lead → NS = 5 - West(declarer 2)
            remainingTricks: 5,
            declarerTricksForStrain: declarer,
            seatOnLead: true,
        }),
        3
    );
    assert.equal(
        ctx.ddMatrixCellTricks({
            seatHand: 1, // East on lead → EW = 5 - North(declarer 4)
            remainingTricks: 5,
            declarerTricksForStrain: declarer,
            seatOnLead: true,
        }),
        1
    );
    assert.equal(
        ctx.ddMatrixCellTricks({
            seatHand: 0,
            remainingTricks: 5,
            declarerTricksForStrain: declarer,
            seatOnLead: false,
        }),
        4
    );
});

test("refreshDdTable fills partial-deal cells for the row seat on lead", async () => {
    // Arrange: 5 cards each. Mock CalcDDtable declarer values per strain/hand.
    // N,E,S,W declarer = 4,2,3,2 → North-on-lead = 5-2 = 3 (not declarer 4).
    const declarerTable = new Array(20).fill(0);
    for (let strain = 0; strain < 5; strain++) {
        declarerTable[strain * 4 + 0] = 4;
        declarerTable[strain * 4 + 1] = 2;
        declarerTable[strain * 4 + 2] = 3;
        declarerTable[strain * 4 + 3] = 2;
    }
    const document = createMockDocument({
        north_spades: "AKQJ5",
        east_hearts: "AKQJ5",
        south_diamonds: "AKQJ5",
        west_clubs: "AKQJ5",
    });
    const ctx = loadDdsWeb(document);
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall() {
            return 1;
        },
        getValue(ptr) {
            // refreshDdTable reads outPtr + index * 4 with outPtr from malloc(0).
            const index = (ptr / 4) | 0;
            return declarerTable[index] ?? 0;
        },
    });

    // Act
    await ctx.refreshDdTable();

    // Assert: North/clubs shows tricks with North on lead, not North as declarer.
    assert.equal(
        String(document.element("result-table").rows[1].cells[1].innerHTML),
        "3"
    );
    // East/clubs: East on lead → 5 - North declarer 4 = 1 (not declarer 2).
    assert.equal(
        String(document.element("result-table").rows[2].cells[1].innerHTML),
        "1"
    );
});

test("formatSolveTimeMs rounds wall time to whole milliseconds", () => {
    const ctx = loadDdsWeb(createMockDocument());

    assert.equal(ctx.formatSolveTimeMs(0), "Solved in 0 ms.");
    assert.equal(ctx.formatSolveTimeMs(0.4), "Solved in 0 ms.");
    assert.equal(ctx.formatSolveTimeMs(0.5), "Solved in 1 ms.");
    assert.equal(ctx.formatSolveTimeMs(12.3), "Solved in 12 ms.");
    assert.equal(ctx.formatSolveTimeMs(41.9), "Solved in 42 ms.");
});

test("refreshDdTable shows Computing under the matrix only after 300 ms, painted before ccall", async () => {
    // Arrange: WASM ccall is sync and blocks timers, so Computing… must be
    // painted before ccall — after the 300 ms grace — or the user never sees it.
    let ccallSawComputing = false;
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        requestAnimationFrame(cb) {
            return setTimeout(cb, 0);
        },
    });
    ctx.setDdTableComputingDelayMs(300);
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall() {
            ccallSawComputing = /Computing/i.test(
                document.element("result").innerHTML
            );
            return 1;
        },
        getValue() {
            return 7;
        },
    });
    ctx.fillFormWithTestData(neswFromPbn(PART_SCORE_PBN));
    // fillForm schedules a solve; wait for it so it does not race the Act call.
    await new Promise((resolve) => setTimeout(resolve, 350));
    ccallSawComputing = false;
    // Force a fresh solve (same PBN would otherwise short-circuit as cached).
    document.element("result-table").rows[1].cells[1].innerHTML = "";

    // Act
    const solve = ctx.refreshDdTable();
    assert.equal(document.element("result").innerHTML, "");

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(
        document.element("result").innerHTML,
        "",
        "Computing… must wait for the 300 ms grace"
    );

    await solve;

    // Assert
    assert.equal(ccallSawComputing, true);
    assert.match(document.element("result").innerHTML, /^Solved in \d+ ms\.$/);
});

test("refreshDdTable shows wall solve time in ms after a successful solve", async () => {
    // Arrange: full part-score deal; mock WASM and a clock that advances 12.4 ms.
    let clock = 1000;
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        performance: {
            now() {
                return clock;
            },
        },
    });
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall() {
            clock += 12.4;
            return 1;
        },
        getValue() {
            return 7;
        },
    });
    loadSampleDeal(ctx, "part_score");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Act
    await ctx.refreshDdTable();

    // Assert
    assert.equal(document.element("result").innerHTML, "Solved in 12 ms.");
    assert.equal(
        String(document.element("result-table").rows[1].cells[1].innerHTML),
        "7"
    );
});

test("updateActionButtons displays all 52 cards in the deck status", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);

    ctx.updateActionButtons();

    const deckStatus = document.element("deck-status").innerHTML;
    assert.equal((deckStatus.match(/data-card=/g) ?? []).length, 52);
    assert.match(deckStatus, /<spade-suit>\u2660/);
    assert.match(deckStatus, /<heart-suit>\u2665/);
    assert.match(deckStatus, /<diamond-suit>\u2666/);
    assert.match(deckStatus, /<club-suit>\u2663/);
    assert.doesNotMatch(deckStatus, /&spades;|&hearts;|&diams;|&clubs;/);
    assert.match(deckStatus, /data-card="SA"/);
    assert.match(deckStatus, /data-card="C2"/);
    // Same pip chrome as dealt holdings: suit glyph, then hand-card buttons.
    assert.match(
        deckStatus,
        /<heart-suit>\u2665<\/heart-suit><button\b[^>]*class="hand-card"[^>]*data-card="HA"/
    );
    assert.doesNotMatch(deckStatus, /deck-card/);
    assert.equal((deckStatus.match(/class="hand-card"/g) ?? []).length, 52);
});

test("updateActionButtons omits cards entered in any hand, including lowercase pips", () => {
    const document = createMockDocument({
        north_spades: "A",
        east_hearts: "k",
    });
    const ctx = loadDdsWeb(document);

    ctx.updateActionButtons();

    assert.equal(document.element("east_hearts").value, "K");
    const deckStatus = document.element("deck-status").innerHTML;
    assert.equal((deckStatus.match(/data-card=/g) ?? []).length, 50);
    assert.doesNotMatch(deckStatus, /data-card="SA"/);
    assert.doesNotMatch(deckStatus, /data-card="HK"/);
    assert.match(deckStatus, /class="hand-card"[^>]*data-card="SK"/);
    assert.doesNotMatch(deckStatus, /deck-card-entered/);
    assert.doesNotMatch(deckStatus, /deck-card/);
});

test("updateActionButtons hides a suit row when all of its cards are in the diagram", () => {
    const document = createMockDocument({
        north_spades: "AKQJT98765432",
    });
    const ctx = loadDdsWeb(document);

    ctx.updateActionButtons();

    const deckStatus = document.element("deck-status").innerHTML;
    assert.doesNotMatch(deckStatus, /<spade-suit>/);
    assert.match(deckStatus, /<heart-suit>/);
    assert.equal((deckStatus.match(/data-card=/g) ?? []).length, 39);
});

test("updateActionButtons shows a card-count note for a partial hand", () => {
    const document = createMockDocument({
        north_spades: "AKQ",
    });
    const ctx = loadDdsWeb(document);

    ctx.updateActionButtons();

    const note = document.element("north-card-count");
    assert.equal(note.hidden, false);
    assert.equal(note.innerHTML, "3 cards");
    assert.equal(document.element("east-card-count").hidden, true);
});

test("updateActionButtons uses singular card for a one-card hand", () => {
    const document = createMockDocument({
        north_spades: "A",
    });
    const ctx = loadDdsWeb(document);

    ctx.updateActionButtons();

    const note = document.element("north-card-count");
    assert.equal(note.hidden, false);
    assert.equal(note.innerHTML, "1 card");
});

test("updateActionButtons hides the card-count note at 0 and 13 cards", () => {
    const document = createMockDocument({
        north_spades: "AKQ",
        east_hearts: "AKQJT98765432",
    });
    const ctx = loadDdsWeb(document);

    ctx.updateActionButtons();

    assert.equal(document.element("north-card-count").hidden, false);
    assert.equal(document.element("east-card-count").hidden, true);
    assert.equal(document.element("east-card-count").innerHTML, "");
    assert.equal(document.element("south-card-count").hidden, true);
    assert.equal(document.element("south-card-count").innerHTML, "");

    document.setValue("north_spades", "");
    ctx.updateActionButtons();

    const note = document.element("north-card-count");
    assert.equal(note.hidden, true);
    assert.equal(note.innerHTML, "");
});

test("handCardHtml renders a clickable button for a card in a hand", () => {
    // Arrange
    const ctx = loadDdsWeb(createMockDocument());
    const card = new ctx.Card("spades", "A");

    // Act
    const html = ctx.handCardHtml("north", card, 0);

    // Assert
    assert.match(html, /<button\b/);
    assert.match(html, /type="button"/);
    assert.match(html, /class="hand-card"/);
    assert.match(html, /draggable="true"/);
    assert.match(html, /data-direction="north"/);
    assert.match(html, /data-card="SA"/);
    assert.match(html, /data-index="0"/);
    assert.match(html, />A<\/button>/);
    assert.match(html, /aria-label="North spade ace"/);
});

test("escapeHtml encodes characters unsafe in HTML text and attributes", () => {
    const ctx = loadDdsWeb(createMockDocument());

    assert.equal(ctx.escapeHtml("&"), "&amp;");
    assert.equal(ctx.escapeHtml("<"), "&lt;");
    assert.equal(ctx.escapeHtml(">"), "&gt;");
    assert.equal(ctx.escapeHtml("\""), "&quot;");
    assert.equal(ctx.escapeHtml("'"), "&#39;");
    assert.equal(ctx.escapeHtml("A&B<C>\"D'"), "A&amp;B&lt;C&gt;&quot;D&#39;");
    assert.equal(ctx.escapeHtml(7), "7");
    assert.equal(ctx.escapeHtml(null), "");
    assert.equal(ctx.escapeHtml(undefined), "");
});

test("hand holdings appear high to low after sanitize", () => {
    // Arrange: typed order may be arbitrary; display follows PIPS rank.
    const document = createMockDocument({ north_spades: "QA" });
    const ctx = loadDdsWeb(document);

    // Act
    ctx.updateActionButtons();
    const html = document.element("north_spades_cards").innerHTML;

    // Assert
    assert.equal(document.element("north_spades").value, "AQ");
    const a = html.indexOf('data-card="SA"');
    const q = html.indexOf('data-card="SQ"');
    assert.ok(a >= 0 && q >= 0);
    assert.ok(a < q, "A before Q matches high-to-low order");
});

test("handHoldingHtml inserts a caret marker at the given index", () => {
    // Arrange
    const document = createMockDocument({ north_spades: "AK" });
    const ctx = loadDdsWeb(document);
    const cards = ctx.collectHands().north;

    // Act
    const beforeFirst = ctx.handHoldingHtml("north", "spades", cards, 0);
    const between = ctx.handHoldingHtml("north", "spades", cards, 1);
    const atEnd = ctx.handHoldingHtml("north", "spades", cards, 2);

    // Assert
    assert.match(
        beforeFirst,
        /^<span class="hand-caret"[^>]*><\/span><button/
    );
    assert.match(
        between,
        /data-card="SA"[^>]*>A<\/button><span class="hand-caret"[^>]*><\/span><button[^>]*data-card="SK"/
    );
    assert.match(
        atEnd,
        /data-card="SK"[^>]*>K<\/button><span class="hand-caret"[^>]*><\/span>$/
    );
});

test("updateHandCardDisplays mirrors suit holdings as hand-card buttons", () => {
    // Arrange
    const document = createMockDocument({
        north_spades: "AQ",
        north_hearts: "k",
        east_clubs: "",
    });
    const ctx = loadDdsWeb(document);

    // Act
    ctx.updateHandCardDisplays(ctx.collectHands());

    // Assert
    const northSpades = document.element("north_spades_cards").innerHTML;
    assert.match(
        northSpades,
        /data-direction="north" data-card="SA"[^>]*>A<\/button>/
    );
    assert.match(
        northSpades,
        /data-direction="north" data-card="SQ"[^>]*>Q<\/button>/
    );
    assert.equal((northSpades.match(/class="hand-card"/g) ?? []).length, 2);

    const northHearts = document.element("north_hearts_cards").innerHTML;
    assert.match(
        northHearts,
        /data-direction="north" data-card="HK"[^>]*>K<\/button>/
    );

    assert.equal(document.element("east_clubs_cards").innerHTML, "");
});

test("updateActionButtons refreshes hand-card displays from inputs", () => {
    // Arrange
    const document = createMockDocument({ north_spades: "JT" });
    const ctx = loadDdsWeb(document);

    // Act
    ctx.updateActionButtons();

    // Assert
    const html = document.element("north_spades_cards").innerHTML;
    assert.match(html, /data-card="SJ"/);
    assert.match(html, /data-card="ST"/);
});

test("handleHandCardClick notifies onHandCardClick with direction and card", () => {
    // Arrange
    const document = createMockDocument({ south_hearts: "KQ" });
    const ctx = loadDdsWeb(document);
    const clicks = [];
    ctx.onHandCardClick = (direction, card) => {
        clicks.push({ direction, key: card.key() });
    };
    const target = {
        closest(selector) {
            assert.equal(selector, ".hand-card");
            return {
                getAttribute(name) {
                    if (name === "data-direction") {
                        return "south";
                    }
                    if (name === "data-card") {
                        return "HK";
                    }
                    if (name === "data-index") {
                        return "0";
                    }
                    return null;
                },
            };
        },
    };

    // Act
    ctx.handleHandCardClick({ target, preventDefault() {} });

    // Assert
    assert.deepEqual(clicks, [{ direction: "south", key: "HK" }]);
});

test("handleHandCardClick places the suit-input caret for editing", () => {
    // Arrange
    const document = createMockDocument({ north_spades: "AQ8" });
    const ctx = loadDdsWeb(document);
    const input = document.element("north_spades");
    const button = {
        getAttribute(name) {
            const attrs = {
                "data-direction": "north",
                "data-card": "SQ",
                "data-index": "1",
            };
            return attrs[name] ?? null;
        },
        getBoundingClientRect() {
            return { left: 100, width: 20 };
        },
    };

    // Act: click the right half → caret after Q (index 2).
    ctx.handleHandCardClick({
        target: {
            closest(selector) {
                return selector === ".hand-card" ? button : null;
            },
        },
        clientX: 115,
        preventDefault() {},
    });

    // Assert
    assert.equal(document.activeElement, input);
    assert.equal(input.selectionStart, 2);
    assert.equal(input.selectionEnd, 2);
    assert.match(
        document.element("north_spades_cards").innerHTML,
        /data-card="SQ"[^>]*>Q<\/button><span class="hand-caret"/
    );
});

test("handleHandCardClick places the caret before a card on a left-half click", () => {
    // Arrange
    const document = createMockDocument({ north_spades: "AQ8" });
    const ctx = loadDdsWeb(document);
    const input = document.element("north_spades");
    const button = {
        getAttribute(name) {
            const attrs = {
                "data-direction": "north",
                "data-card": "SQ",
                "data-index": "1",
            };
            return attrs[name] ?? null;
        },
        getBoundingClientRect() {
            return { left: 100, width: 20 };
        },
    };

    // Act: click the left half → caret before Q (index 1).
    ctx.handleHandCardClick({
        target: {
            closest(selector) {
                return selector === ".hand-card" ? button : null;
            },
        },
        clientX: 105,
        preventDefault() {},
    });

    // Assert
    assert.equal(document.activeElement, input);
    assert.equal(input.selectionStart, 1);
});

test("backspace at the caret removes the pip to the left", () => {
    // Arrange
    const document = createMockDocument({ north_spades: "AQ8" });
    const ctx = loadDdsWeb(document);
    ctx.pageLoad();
    const input = document.element("north_spades");
    input.focus();
    input.setSelectionRange(2, 2); // after Q

    // Act: simulate Backspace editing the value, then the input event.
    input.value = "A8";
    input.setSelectionRange(1, 1);
    input.dispatch("input", {});

    // Assert
    assert.equal(input.value, "A8");
    const html = document.element("north_spades_cards").innerHTML;
    assert.match(html, /data-card="SA"/);
    assert.match(html, /data-card="S8"/);
    assert.doesNotMatch(html, /data-card="SQ"/);
});

test("typing at the caret inserts a pip at the insertion point", () => {
    // Arrange
    const document = createMockDocument({ north_spades: "A8" });
    const ctx = loadDdsWeb(document);
    ctx.pageLoad();
    const input = document.element("north_spades");
    input.focus();
    input.setSelectionRange(1, 1); // between A and 8

    // Act
    input.value = "AQ8";
    input.setSelectionRange(2, 2);
    input.dispatch("input", {});

    // Assert
    assert.equal(input.value, "AQ8");
    const html = document.element("north_spades_cards").innerHTML;
    const a = html.indexOf('data-card="SA"');
    const q = html.indexOf('data-card="SQ"');
    const eight = html.indexOf('data-card="S8"');
    assert.ok(a < q && q < eight);
});

test("leaving a suit input clears the hand-caret without rewriting card buttons", () => {
    // Arrange: mousedown on a hand-card blurs the suit input before click/drag
    // completes. A full holding redraw would replace the button and break the
    // gesture (e2e: click Q to place caret, then Backspace).
    const document = createMockDocument({ north_spades: "AK" });
    const ctx = loadDdsWeb(document);
    ctx.pageLoad();
    const input = document.element("north_spades");
    const holder = document.element("north_spades_cards");
    input.focus();
    input.setSelectionRange(2, 2);
    ctx.updateHandCardDisplays(ctx.collectHands());
    assert.match(holder.innerHTML, /hand-caret/);
    holder.innerHTML = holder.innerHTML.replace(
        'data-card="SA"',
        'data-card="SA" data-test-stable="1"'
    );

    // Act: focus leaves the suit input (as on card mousedown).
    document.activeElement = document.body;
    ctx.handleDocumentFocusOut({ target: input });

    // Assert: caret gone; card markup otherwise untouched.
    assert.doesNotMatch(holder.innerHTML, /hand-caret/);
    assert.match(holder.innerHTML, /data-test-stable="1"/);
});

test("About restore skips disabled suit inputs during play", () => {
    // Arrange: play mode disables suit inputs; lastFocusedHandInput may still
    // point at the pre-play field. Prefer the menu label so dismiss leaves a
    // focusable visible target.
    const document = createMockDocument({ north_spades: "AK" });
    const ctx = loadDdsWeb(document);
    const input = document.element("north_spades");
    input.focus();
    ctx.noteHandInputFocus();
    input.disabled = true;
    const label = { id: "dds-label", focus() {} };

    // Act
    const target = ctx.aboutRestoreTarget(label);

    // Assert
    assert.equal(target, label);
});

test("About restore during play redraws via renderPlayUi not raw suit inputs", () => {
    // Arrange: suit inputs still hold the original deal; play UI must show
    // remaining cards only.
    const document = createMockDocument({ north_spades: "AKQ" });
    const ctx = loadDdsWeb(document);
    let playUiCalls = 0;
    ctx.isPlayMode = () => true;
    ctx.renderPlayUi = () => {
        playUiCalls += 1;
    };
    const label = {
        id: "dds-label",
        focus() {
            document.activeElement = label;
        },
        classList: {
            _names: new Set(),
            add(name) {
                this._names.add(name);
            },
            remove(name) {
                this._names.delete(name);
            },
            contains(name) {
                return this._names.has(name);
            },
        },
        addEventListener() {},
        removeEventListener() {},
    };

    // Act
    ctx.focusAboutRestoreTarget(label);

    // Assert
    assert.equal(playUiCalls, 1);
});

test("pageLoad focuses North spades with a caret so typing needs no click", () => {
    // Arrange / Act: refresh must leave North's spades keyboard-ready — same as
    // before the About focus work — without requiring a click on the diagram.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.pageLoad();

    // Assert
    assert.equal(document.activeElement && document.activeElement.id, "north_spades");
    assert.match(
        document.element("north_spades_cards").innerHTML,
        /hand-caret/
    );
});

test("handleHandSuitClick focuses the suit input at end of the holding", () => {
    // Arrange
    const document = createMockDocument({ north_spades: "AK" });
    const ctx = loadDdsWeb(document);
    const input = document.element("north_spades");
    const suitRow = {
        querySelector(selector) {
            assert.equal(selector, ".hand-suit-input");
            return input;
        },
    };
    const target = {
        closest(selector) {
            if (selector === ".hand-card") {
                return null;
            }
            if (selector === ".hand-suit") {
                return suitRow;
            }
            return null;
        },
    };

    // Act
    ctx.handleHandSuitClick({ target });

    // Assert
    assert.equal(document.activeElement, input);
    assert.equal(input.selectionStart, 2);
    assert.equal(input.selectionEnd, 2);
});

test("handleHandCardClick ignores clicks outside a hand-card", () => {
    // Arrange
    const ctx = loadDdsWeb(createMockDocument());
    let called = false;
    ctx.onHandCardClick = () => {
        called = true;
    };

    // Act
    ctx.handleHandCardClick({
        target: {
            closest() {
                return null;
            },
        },
        preventDefault() {},
    });

    // Assert
    assert.equal(called, false);
});

test("pageLoad wires hand-card clicks on the diagram", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const clicks = [];
    ctx.onHandCardClick = (direction, card) => {
        clicks.push({ direction, key: card.key() });
    };

    // Act
    ctx.pageLoad();
    document.dispatch("click", {
        target: {
            closest(selector) {
                if (selector !== ".hand-card") {
                    return null;
                }
                return {
                    getAttribute(name) {
                        if (name === "data-direction") {
                            return "west";
                        }
                        if (name === "data-card") {
                            return "C2";
                        }
                        return null;
                    },
                };
            },
        },
        preventDefault() {},
    });

    // Assert
    assert.deepEqual(clicks, [{ direction: "west", key: "C2" }]);
});

test("openingLeader is the declarer LHO", () => {
    // Arrange
    const ctx = loadDdsWeb(createMockDocument());

    // Assert
    assert.equal(ctx.openingLeader("south"), "west");
    assert.equal(ctx.openingLeader("west"), "north");
    assert.equal(ctx.openingLeader("north"), "east");
    assert.equal(ctx.openingLeader("east"), "south");
});

test("pipFromDdsRank maps DDS ranks 2-14 onto pips", () => {
    const ctx = loadDdsWeb(createMockDocument());

    assert.equal(ctx.pipFromDdsRank(14), "A");
    assert.equal(ctx.pipFromDdsRank(13), "K");
    assert.equal(ctx.pipFromDdsRank(12), "Q");
    assert.equal(ctx.pipFromDdsRank(11), "J");
    assert.equal(ctx.pipFromDdsRank(10), "T");
    assert.equal(ctx.pipFromDdsRank(9), "9");
    assert.equal(ctx.pipFromDdsRank(2), "2");
});

test("leadTricksMapFromSolverOutput expands suit/rank/score triples to card keys", () => {
    // Arrange: flat buffer from dds_web_solve_leads
    const ctx = loadDdsWeb(createMockDocument());
    const out = [
        2,
        0, 14, 7, // SA → 7
        3, 10, 5, // CT → 5
    ];

    // Act
    const map = ctx.leadTricksMapFromSolverOutput(out);

    // Assert
    assert.equal(map.SA, 7);
    assert.equal(map.CT, 5);
});

test("solveOpeningLeadTricks rejects when WASM reports more than 13 leads", async () => {
    // Arrange: corrupted out_leads[0] past the fixed 13-card buffer.
    const ctx = loadDdsWeb(createMockDocument());
    const heap = new Int32Array(1 + 13 * 3);
    heap[0] = 14;
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall: () => 1,
        getValue(ptr) {
            return heap[(ptr / 4) | 0] ?? 0;
        },
    });
    const hands = {
        north: [],
        east: [],
        south: [],
        west: [],
    };

    // Act / Assert: must not walk past the malloc'd buffer.
    await assert.rejects(
        () => ctx.solveOpeningLeadTricks(hands, {
            direction: "south",
            denomination: "N",
        }),
        /invalid card count \(14\)/
    );
});

test("solveOpeningLeadTricks rejects a negative lead count from WASM", async () => {
    const ctx = loadDdsWeb(createMockDocument());
    const heap = new Int32Array(1);
    heap[0] = -1;
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall: () => 1,
        getValue(ptr) {
            return heap[(ptr / 4) | 0] ?? 0;
        },
    });

    await assert.rejects(
        () => ctx.solveOpeningLeadTricks(
            { north: [], east: [], south: [], west: [] },
            { direction: "south", denomination: "N" }
        ),
        /invalid card count \(-1\)/
    );
});

test("readExpandedLeads error does not say lead solve for play path", async () => {
    // Arrange: shared reader used by solvePlayPosition; message must be generic.
    const ctx = loadDdsWeb(createMockDocument());
    const heap = new Int32Array(1);
    heap[0] = 14;
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall: () => 1,
        getValue(ptr) {
            return heap[(ptr / 4) | 0] ?? 0;
        },
    });
    const state = ctx.createPlayState({
        hands: partScoreHands(ctx),
        declarer: "south",
        denomination: "N",
        targetTricks: 6,
    });

    // Act / Assert
    await assert.rejects(
        () => ctx.solvePlayPosition(state),
        (err) => {
            assert.match(String(err.message), /DDS solve returned invalid card count/);
            assert.doesNotMatch(String(err.message), /lead solve/);
            return true;
        }
    );
});

test("solveOpeningLeadTricks accepts a full 13-lead buffer from WASM", async () => {
    const ctx = loadDdsWeb(createMockDocument());
    const heap = new Int32Array(1 + 13 * 3);
    heap[0] = 13;
    for (let i = 0; i < 13; i++) {
        heap[1 + 3 * i] = 0; // spades
        heap[1 + 3 * i + 1] = 14 - i; // A..2
        heap[1 + 3 * i + 2] = i;
    }
    let getValueCalls = 0;
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall: () => 1,
        getValue(ptr) {
            getValueCalls += 1;
            return heap[(ptr / 4) | 0] ?? 0;
        },
    });

    const map = await ctx.solveOpeningLeadTricks(
        { north: [], east: [], south: [], west: [] },
        { direction: "south", denomination: "N" }
    );

    assert.equal(map.SA, 0);
    assert.equal(map.S2, 12);
    // 1 count + 13 * 3 fields
    assert.equal(getValueCalls, 1 + 13 * 3);
});

test("handCardHtml renders a lower-right tricks numeral when provided", () => {
    // Arrange
    const ctx = loadDdsWeb(createMockDocument());
    const card = new ctx.Card("spades", "K");

    // Act
    const html = ctx.handCardHtml("west", card, 0, 7);

    // Assert
    assert.match(html, /class="hand-card[^"]*hand-card-with-tricks/);
    assert.match(
        html,
        /<span class="hand-card-tricks"[^>]*>7<\/span>/
    );
    assert.match(html, />K<span class="hand-card-tricks"/);
});

test("handCardHtml omits tricks numeral when score is absent", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const html = ctx.handCardHtml("west", new ctx.Card("spades", "K"), 0);

    assert.doesNotMatch(html, /hand-card-tricks/);
    assert.doesNotMatch(html, /hand-card-with-tricks/);
});

test("handHoldingHtml badges only cards present in the lead-tricks map", () => {
    // Arrange
    const document = createMockDocument({ west_spades: "KQ" });
    const ctx = loadDdsWeb(document);
    const cards = ctx.collectHands().west;

    // Act
    const html = ctx.handHoldingHtml(
        "west",
        "spades",
        cards,
        -1,
        { SK: 8, SQ: 5 }
    );

    // Assert
    assert.match(
        html,
        /data-card="SK"[^>]*>K<span class="hand-card-tricks"[^>]*>8<\/span>/
    );
    assert.match(
        html,
        /data-card="SQ"[^>]*>Q<span class="hand-card-tricks"[^>]*>5<\/span>/
    );
});

test("hand-card-tricks CSS places a small numeral in the lower-right corner", () => {
    // Arrange
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    const handCardMatch = css.match(/\.hand-card\s*\{([^}]*)\}/s);

    // Assert
    assert.ok(handCardMatch, ".hand-card rule present");
    const handCardRules = handCardMatch[1];
    assert.match(handCardRules, /position:\s*relative/);
    // Smaller than the seat base so the corner tricks digit does not intersect the pip.
    assert.match(handCardRules, /font-size:\s*(?:0\.\d+em|[1-2]?\d(?:\.\d+)?px)/);
    assert.doesNotMatch(handCardRules, /font-size:\s*30px/);
    assert.match(css, /\.hand-card-tricks\s*\{[^}]*position:\s*absolute/s);
    assert.match(css, /\.hand-card-tricks\s*\{[^}]*right:/s);
    assert.match(css, /\.hand-card-tricks\s*\{[^}]*bottom:/s);
    assert.match(css, /\.hand-card-tricks\s*\{[^}]*font-size:\s*0\.\d+em/s);
});

test("denominationDisplayHtml renders suit glyphs and NT", () => {
    // Arrange
    const ctx = loadDdsWeb(createMockDocument());

    // Act / Assert
    assert.match(ctx.denominationDisplayHtml("H"), /<heart-suit>♥<\/heart-suit>/);
    assert.match(ctx.denominationDisplayHtml("S"), /<spade-suit>♠<\/spade-suit>/);
    assert.match(ctx.denominationDisplayHtml("D"), /<diamond-suit>♦<\/diamond-suit>/);
    assert.match(ctx.denominationDisplayHtml("C"), /<club-suit>♣<\/club-suit>/);
    assert.equal(ctx.denominationDisplayHtml("N"), "NT");
    assert.equal(ctx.denominationDisplayHtml("X"), "");
});

test("contractStatusHtml shows denomination and declarer", () => {
    // Arrange: East declares hearts.
    const ctx = loadDdsWeb(createMockDocument());

    // Act
    const html = ctx.contractStatusHtml({ direction: "east", denomination: "H" });

    // Assert: denomination, then "by", then declarer on one row.
    assert.match(html, /class="contract-status-denom"/);
    assert.match(html, /<heart-suit>♥<\/heart-suit>/);
    assert.match(html, /class="contract-status-by"[^>]*>by</);
    assert.match(html, /class="contract-status-declarer"[^>]*>E</);
    assert.match(
        html,
        /contract-status-denom[\s\S]*contract-status-by[\s\S]*contract-status-declarer/
    );
    assert.match(html, /aria-label="Hearts; East declares"/);
});

test("contractStatusHtml uses NT and South when South declares notrump", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const html = ctx.contractStatusHtml({ direction: "south", denomination: "N" });

    assert.match(html, /class="contract-status-denom"[^>]*>NT</);
    assert.match(html, /class="contract-status-by"[^>]*>by</);
    assert.match(html, /class="contract-status-declarer"[^>]*>S</);
    assert.match(html, /aria-label="Notrump; South declares"/);
});

test("contractStatusHtml shows on-lead wording for partial deals", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const html = ctx.contractStatusHtml(
        { direction: "north", denomination: "S" },
        { onLead: true }
    );

    assert.match(html, /class="contract-status-by"[^>]*>lead</);
    assert.match(html, /class="contract-status-declarer"[^>]*>N</);
    assert.match(html, /aria-label="Spades; North on lead"/);
});

test("updateResultTableHint is hidden when the matrix is unsolved", () => {
    const document = createMockDocument({
        north_spades: "A",
        east_hearts: "A",
        south_diamonds: "A",
        west_clubs: "A",
    });
    const ctx = loadDdsWeb(document);
    const hint = document.element("result-table-hint");
    hint.hidden = false;
    hint.textContent = "Click a cell to play out that contract";

    ctx.updateResultTableHint(ctx.collectHands());

    assert.equal(hint.hidden, true);
    assert.equal(hint.textContent, "");
});

test("updateResultTableHint hides when matrix digits are stale for current PBN", () => {
    // Arrange: solved partial deal — digits match lastDdTablePbn.
    const document = createMockDocument({
        north_spades: "A",
        east_hearts: "A",
        south_diamonds: "A",
        west_clubs: "A",
    });
    const ctx = loadDdsWeb(document);
    const hint = document.element("result-table-hint");
    document.element("result-table").rows[1].cells[1].innerHTML = "1";
    ctx.lastDdTablePbn = ctx.handsToPbn(ctx.collectHands());
    ctx.updateResultTableHint(ctx.collectHands());
    assert.equal(hint.hidden, false);

    // Act: edit without changing hand lengths; digits remain but cache key is stale.
    document.setValue("north_spades", "K");
    ctx.updateResultTableHint(ctx.collectHands());

    // Assert: do not advertise clickable results for an unsolved deal.
    assert.equal(hint.hidden, true);
    assert.equal(hint.textContent, "");
});

test("ddTableLooksPopulated requires digits and a matching PBN cache key", () => {
    const document = createMockDocument({
        north_spades: "A",
        east_hearts: "A",
        south_diamonds: "A",
        west_clubs: "A",
    });
    const ctx = loadDdsWeb(document);
    const table = document.element("result-table");
    const hands = ctx.collectHands();

    assert.equal(ctx.ddTableLooksPopulated(table, hands), false);

    table.rows[1].cells[1].innerHTML = "1";
    assert.equal(ctx.ddTableLooksPopulated(table, hands), false);

    ctx.lastDdTablePbn = ctx.handsToPbn(hands);
    assert.equal(ctx.ddTableLooksPopulated(table, hands), true);

    document.setValue("north_spades", "K");
    assert.equal(ctx.ddTableLooksPopulated(table, ctx.collectHands()), false);
});

test("updateResultTableHint describes lead selection for partial deals", () => {
    const document = createMockDocument({
        north_spades: "A",
        east_hearts: "A",
        south_diamonds: "A",
        west_clubs: "A",
    });
    const ctx = loadDdsWeb(document);
    const hint = document.element("result-table-hint");
    // Matrix must be populated before the click-to-lead hint is shown.
    document.element("result-table").rows[1].cells[1].innerHTML = "1";
    ctx.lastDdTablePbn = ctx.handsToPbn(ctx.collectHands());

    ctx.updateResultTableHint(ctx.collectHands());

    assert.equal(hint.hidden, false);
    assert.equal(
        hint.textContent,
        "Click a cell to place the corresponding player on lead"
    );

    loadSampleDeal(ctx, "part_score");
    document.element("result-table").rows[1].cells[1].innerHTML = "7";
    ctx.lastDdTablePbn = ctx.handsToPbn(ctx.collectHands());
    ctx.updateResultTableHint(ctx.collectHands());
    assert.equal(hint.hidden, false);
    assert.equal(
        hint.textContent,
        "Click a cell to play out that contract"
    );
});

test("clear_results hides the matrix hint", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const hint = document.element("result-table-hint");
    document.element("result-table").rows[1].cells[1].innerHTML = "7";
    hint.hidden = false;
    hint.textContent = "Click a cell to play out that contract";

    ctx.clear_results();

    assert.equal(hint.hidden, true);
    assert.equal(hint.textContent, "");
    assert.equal(document.element("result-table").rows[1].cells[1].innerHTML, "");
});

test("editing a full deal down to a partial deal switches to lead-on-click mode", async () => {
    // Arrange: full deal with a selected contract (South declares NT → West leads).
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.refreshDdTable = async () => {};
    ctx.refreshPlayTricks = async () => {};
    ctx.solvePlayPosition = async () => ({ SK: 0 });
    const hint = document.element("result-table-hint");
    const southNt = document.element("result-table").rows[3].cells[5];
    loadSampleDeal(ctx, "part_score");
    // fillForm clears the matrix; restore digits so play can start and the hint shows.
    southNt.innerHTML = "6";
    southNt.textContent = "6";
    document.element("result-table").rows[1].cells[1].innerHTML = "7";
    ctx.lastDdTablePbn = ctx.handsToPbn(ctx.collectHands());
    ctx.updateResultTableHint(ctx.collectHands());
    ctx.handleResultTableClick({
        target: {
            closest() {
                return southNt;
            },
        },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(ctx.isPlayMode(), true);
    assert.equal(ctx.playState.leadSeat, "west");
    assert.equal(hint.hidden, false);
    assert.equal(
        hint.textContent,
        "Click a cell to play out that contract"
    );

    // Act: Edit hands, then remove one card from each seat (12 each).
    ctx.exitPlay();
    document.setValue("north_diamonds", ""); // was "5"
    document.setValue("east_clubs", "KQ"); // was "KQ9"
    document.setValue("south_spades", "97"); // was "972"
    document.setValue("west_clubs", "T"); // was "T5"
    // refreshDdTable is stubbed; simulate a solved matrix for the new deal.
    document.element("result-table").rows[1].cells[1].innerHTML = "1";
    ctx.lastDdTablePbn = ctx.handsToPbn(ctx.collectHands());
    ctx.updateActionButtons();

    // Assert: treated like a fresh partial deal — lead hint, no leftover contract.
    assert.equal(ctx.selectedContract(), null);
    assert.equal(hint.hidden, false);
    assert.equal(
        hint.textContent,
        "Click a cell to place the corresponding player on lead"
    );
    assert.equal(
        document.element("result-table").rows[1].cells[1].getAttribute("aria-label"),
        "Clubs; North on lead"
    );

    // Clicking North/spades puts North on lead (not East as North's LHO).
    const northSpades = document.element("result-table").rows[1].cells[4];
    northSpades.innerHTML = "1";
    northSpades.textContent = "1";
    ctx.handleResultTableClick({
        target: {
            closest() {
                return northSpades;
            },
        },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(ctx.isPlayMode(), true);
    assert.equal(ctx.playState.leadSeat, "north");
    assert.equal(ctx.playState.absoluteSideTricks, true);
});

test("leaving a full deal clears a pending cell selection for a fresh partial", () => {
    // Arrange: full deal with a cell chosen before play could start (empty target).
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.refreshDdTable = async () => {};
    const southNt = document.element("result-table").rows[3].cells[5];
    southNt.innerHTML = "";
    southNt.textContent = "";
    loadSampleDeal(ctx, "part_score");
    ctx.updateActionButtons();
    ctx.handleResultTableClick({
        target: {
            closest() {
                return southNt;
            },
        },
    });
    assert.equal(ctx.selectedContract()?.direction, "south");
    assert.equal(ctx.isPlayMode(), false);

    // Act: edit down to 12 cards each (partial).
    document.setValue("north_diamonds", "");
    document.setValue("east_clubs", "KQ");
    document.setValue("south_spades", "97");
    document.setValue("west_clubs", "T");
    ctx.updateActionButtons();

    // Assert: selection does not carry over; next click is a fresh lead choice.
    assert.equal(ctx.selectedContract(), null);
    document.element("result-table").rows[1].cells[1].innerHTML = "1";
    ctx.lastDdTablePbn = ctx.handsToPbn(ctx.collectHands());
    ctx.updateResultTableHint(ctx.collectHands());
    assert.equal(
        document.element("result-table-hint").textContent,
        "Click a cell to place the corresponding player on lead"
    );
    assert.equal(southNt.classList.contains("result-cell-selected"), false);
});

test("ensurePlayForSelectedContract puts the clicked seat on lead for partial deals", () => {
    const document = createMockDocument({
        north_spades: "AK",
        east_hearts: "AK",
        south_diamonds: "AK",
        west_clubs: "AK",
    });
    const ctx = loadDdsWeb(document);
    // North / spades cell shows 1 trick; click means North on lead, not East.
    document.element("result-table").rows[1].cells[4].textContent = "1";
    ctx.selectedContractState = { direction: "north", denomination: "S" };

    assert.equal(ctx.ensurePlayForSelectedContract(), true);
    assert.equal(ctx.isPlayMode(), true);
    assert.equal(ctx.playState.leadSeat, "north");
    assert.equal(ctx.playState.absoluteSideTricks, true);
});

test("createPlayState respects an explicit leadSeat", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const state = ctx.createPlayState({
        hands: handsFromKeys(ctx, {
            north: ["SA"],
            east: ["HA"],
            south: ["DA"],
            west: ["CA"],
        }),
        declarer: "south",
        denomination: "N",
        targetTricks: 1,
        leadSeat: "south",
    });

    assert.equal(state.leadSeat, "south");
});

test("updateContractStatus hides the NE panel when no contract is selected", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const status = document.element("contract-status");
    status.hidden = false;
    status.innerHTML = "stale";

    // Act
    ctx.updateContractStatus();

    // Assert
    assert.equal(status.hidden, true);
    assert.equal(status.innerHTML, "");
});

test("handleResultTableClick selects declarer and denomination from a cell", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const table = document.element("result-table");
    const cell = table.rows[2].cells[3]; // East / Hearts
    const selections = [];
    ctx.onContractSelect = (direction, denomination) => {
        selections.push({ direction, denomination });
    };

    // Act
    ctx.handleResultTableClick({
        target: {
            closest(selector) {
                assert.equal(selector, "#result-table td");
                return cell;
            },
        },
    });

    // Assert
    const selected = ctx.selectedContract();
    assert.equal(selected.direction, "east");
    assert.equal(selected.denomination, "H");
    assert.deepEqual(selections, [{ direction: "east", denomination: "H" }]);
    assert.equal(cell.classList.contains("result-cell-selected"), true);

    const status = document.element("contract-status");
    assert.equal(status.hidden, false);
    assert.match(status.innerHTML, /<heart-suit>♥<\/heart-suit>/);
    assert.match(status.innerHTML, /class="contract-status-by"[^>]*>by</);
    assert.match(status.innerHTML, /class="contract-status-declarer"[^>]*>E</);
});

test("handleResultTableClick moves the highlight to the newly clicked cell", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const table = document.element("result-table");
    const first = table.rows[1].cells[1]; // North / Clubs
    const second = table.rows[4].cells[5]; // West / NT

    // Act
    ctx.handleResultTableClick({
        target: {
            closest() {
                return first;
            },
        },
    });
    ctx.handleResultTableClick({
        target: {
            closest() {
                return second;
            },
        },
    });

    // Assert
    assert.equal(first.classList.contains("result-cell-selected"), false);
    assert.equal(second.classList.contains("result-cell-selected"), true);
    const selected = ctx.selectedContract();
    assert.equal(selected.direction, "west");
    assert.equal(selected.denomination, "N");
});

test("switching contracts restarts play and clears prior play badges", async () => {
    // Arrange: first contract has badges; switch while a follow-up solve is slow.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.refreshDdTable = async () => {};

    let playCalls = 0;
    let resolveSecondSolve;
    const targetsSeen = [];
    ctx.solvePlayPosition = (state) => {
        playCalls += 1;
        targetsSeen.push(state.targetTricks);
        if (playCalls === 1) {
            return Promise.resolve({ SK: 0, HA: -1 });
        }
        return new Promise((resolve) => {
            resolveSecondSolve = resolve;
        });
    };

    loadSampleDeal(ctx, "part_score");
    const southNt = document.element("result-table").rows[3].cells[5];
    const northClubs = document.element("result-table").rows[1].cells[1];
    southNt.innerHTML = "6";
    southNt.textContent = "6";
    northClubs.innerHTML = "5";
    northClubs.textContent = "5";

    ctx.handleResultTableClick({
        target: {
            closest() {
                return southNt;
            },
        },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.match(
        document.element("west_spades_cards").innerHTML,
        /hand-card-tricks/
    );

    // Act: select a different contract.
    ctx.handleResultTableClick({
        target: {
            closest() {
                return northClubs;
            },
        },
    });

    // Assert: selection moved; prior badges cleared until the new solve settles.
    assert.equal(ctx.selectedContract().direction, "north");
    assert.equal(ctx.selectedContract().denomination, "C");
    assert.equal(ctx.playState.targetTricks, 5);
    assert.doesNotMatch(
        document.element("west_spades_cards").innerHTML,
        /hand-card-tricks/
    );

    if (typeof resolveSecondSolve === "function") {
        resolveSecondSolve({ CK: 1 });
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(targetsSeen.length >= 1);
    assert.equal(targetsSeen[0], 6);
});

test("handleResultTableClick clears selection when the selected cell is clicked again", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const table = document.element("result-table");
    const cell = table.rows[2].cells[3]; // East / Hearts
    const selections = [];
    ctx.onContractSelect = (direction, denomination) => {
        selections.push({ direction, denomination });
    };

    // Act: select, then click the same cell again.
    ctx.handleResultTableClick({
        target: {
            closest() {
                return cell;
            },
        },
    });
    ctx.handleResultTableClick({
        target: {
            closest() {
                return cell;
            },
        },
    });

    // Assert
    assert.equal(ctx.selectedContract(), null);
    assert.equal(cell.classList.contains("result-cell-selected"), false);
    assert.deepEqual(selections, [
        { direction: "east", denomination: "H" },
        { direction: null, denomination: null },
    ]);

    const status = document.element("contract-status");
    assert.equal(status.hidden, true);
    assert.equal(status.innerHTML, "");
});

test("clearing contract ignores an in-flight opening-lead solve", async () => {
    // Arrange: select a contract, start a lead solve, then clear without the
    // deal-solve queue cleaning up afterward (so only request invalidation
    // protects against a late write).
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const cell = document.element("result-table").rows[3].cells[5]; // South / NT
    let resolveSolve;
    let tricksPassedToHolding = null;

    loadSampleDeal(ctx, "part_score");
    ctx.scheduleDealSolve = () => Promise.resolve();
    ctx.handleResultTableClick({
        target: {
            closest() {
                return cell;
            },
        },
    });
    assert.equal(ctx.selectedContract().direction, "south");

    ctx.solveOpeningLeadTricks = () => new Promise((resolve) => {
        resolveSolve = resolve;
    });
    const inflight = ctx.refreshOpeningLeadTricks();

    // Act: clear selection while the lead solve is still pending.
    ctx.handleResultTableClick({
        target: {
            closest() {
                return cell;
            },
        },
    });
    assert.equal(ctx.selectedContract(), null);

    // Watch handHoldingHtml after clear for a late leadTricksByCardKey write.
    const origHolding = ctx.handHoldingHtml;
    ctx.handHoldingHtml = (direction, suit, cards, caretIndex, tricksByKey) => {
        if (tricksByKey) {
            tricksPassedToHolding = { ...tricksByKey };
        }
        return origHolding(direction, suit, cards, caretIndex, tricksByKey);
    };

    resolveSolve({ SK: 7, HA: 5 });
    await inflight;
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Assert: late completion must not feed tricks into the hand diagram.
    assert.equal(tricksPassedToHolding, null);
});

test("handleResultTableClick ignores clicks outside a result data cell", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    let called = false;
    ctx.onContractSelect = () => {
        called = true;
    };

    // Act
    ctx.handleResultTableClick({
        target: {
            closest() {
                return null;
            },
        },
    });

    // Assert
    assert.equal(called, false);
    assert.equal(ctx.selectedContract(), null);
});

test("pageLoad wires result-table cell clicks", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const cell = document.element("result-table").rows[3].cells[4]; // South / Spades
    const selections = [];
    ctx.onContractSelect = (direction, denomination) => {
        selections.push({ direction, denomination });
    };

    // Act
    ctx.pageLoad();
    document.dispatch("click", {
        target: {
            closest(selector) {
                return selector === "#result-table td" ? cell : null;
            },
        },
    });

    // Assert
    assert.deepEqual(selections, [{ direction: "south", denomination: "S" }]);
    assert.equal(cell.classList.contains("result-cell-selected"), true);
});

test("pageLoad makes result data cells keyboard-operable buttons", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const table = document.element("result-table");

    // Act
    ctx.pageLoad();

    // Assert: every data cell is a focusable button with a contract label.
    const northClubs = table.rows[1].cells[1];
    assert.equal(northClubs.tabIndex, 0);
    assert.equal(northClubs.getAttribute("role"), "button");
    assert.equal(
        northClubs.getAttribute("aria-label"),
        "Clubs; North declares"
    );

    const southNt = table.rows[3].cells[5];
    assert.equal(southNt.tabIndex, 0);
    assert.equal(southNt.getAttribute("role"), "button");
    assert.equal(
        southNt.getAttribute("aria-label"),
        "Notrump; South declares"
    );

    // Header cells stay non-interactive.
    assert.notEqual(table.rows[0].cells[1].tabIndex, 0);
    assert.equal(table.rows[0].cells[1].getAttribute("role"), null);
    assert.notEqual(table.rows[1].cells[0].tabIndex, 0);
});

test("result cell aria-labels describe on-lead for partial deals", () => {
    const document = createMockDocument({
        north_spades: "A",
        east_hearts: "A",
        south_diamonds: "A",
        west_clubs: "A",
    });
    const ctx = loadDdsWeb(document);
    const table = document.element("result-table");
    ctx.pageLoad();
    ctx.updateActionButtons();

    assert.equal(
        table.rows[1].cells[1].getAttribute("aria-label"),
        "Clubs; North on lead"
    );
    assert.equal(
        table.rows[3].cells[5].getAttribute("aria-label"),
        "Notrump; South on lead"
    );
});

test("handleResultTableKeyDown selects a contract on Enter", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const cell = document.element("result-table").rows[2].cells[3]; // East / Hearts
    cell.closest = (selector) =>
        selector === "#result-table td" ? cell : null;
    const selections = [];
    ctx.onContractSelect = (direction, denomination) => {
        selections.push({ direction, denomination });
    };

    // Act
    ctx.handleResultTableKeyDown({
        key: "Enter",
        target: cell,
        preventDefault() {
            assert.fail("Enter should not call preventDefault");
        },
    });

    // Assert
    assert.deepEqual(selections, [{ direction: "east", denomination: "H" }]);
    assert.equal(ctx.selectedContract().direction, "east");
    assert.equal(ctx.selectedContract().denomination, "H");
});

test("handleResultTableKeyDown selects a contract on Space and prevents scroll", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const cell = document.element("result-table").rows[4].cells[5]; // West / NT
    cell.closest = (selector) =>
        selector === "#result-table td" ? cell : null;
    let prevented = false;

    // Act
    ctx.handleResultTableKeyDown({
        key: " ",
        target: cell,
        preventDefault() {
            prevented = true;
        },
    });

    // Assert
    assert.equal(prevented, true);
    assert.equal(ctx.selectedContract().direction, "west");
    assert.equal(ctx.selectedContract().denomination, "N");
});

test("handleResultTableKeyDown ignores keys outside result cells", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    let prevented = false;

    ctx.handleResultTableKeyDown({
        key: "Enter",
        target: {
            closest() {
                return null;
            },
        },
        preventDefault() {
            prevented = true;
        },
    });
    ctx.handleResultTableKeyDown({
        key: "Tab",
        target: document.element("result-table").rows[1].cells[1],
        preventDefault() {
            prevented = true;
        },
    });

    assert.equal(prevented, false);
    assert.equal(ctx.selectedContract(), null);
});

test("pageLoad wires result-table keyboard activation", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const cell = document.element("result-table").rows[3].cells[4];
    cell.closest = (selector) =>
        selector === "#result-table td" ? cell : null;

    ctx.pageLoad();
    document.dispatch("keydown", {
        key: "Enter",
        target: cell,
        preventDefault() {},
    });

    assert.equal(ctx.selectedContract().direction, "south");
    assert.equal(ctx.selectedContract().denomination, "S");
});

test("result-cell-selected highlight is defined in CSS", () => {
    // Arrange
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");

    // Assert
    assert.match(css, /#result-table\s+td\.result-cell-selected\s*\{/s);
    assert.match(css, /#result-table\s+td\s*\{[^}]*cursor:\s*pointer/s);
    assert.match(css, /#result-table\s+td:focus-visible\s*\{/s);
});

test("menubar CSS styles dropdown panels and labels", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");

    assert.match(css, /\.menubar\s*\{/s);
    assert.match(css, /\.menu-panel\s*\{/s);
    assert.match(css, /\.menu-label\s*\{/s);
    assert.match(css, /\.menu-submenu\s*\{/s);
    assert.match(css, /\.menu-label\.focus-visible-fallback\s*\{/s);
    assert.match(css, /#dds-about-ok\.focus-visible-fallback\s*\{/s);
    // A bare `.focus-visible-fallback` rule later in the file would override
    // the menubar's var(--menu-focus) ring with the About OK blue.
    assert.doesNotMatch(
        css,
        /(?:^|[,}\s])\.focus-visible-fallback\s*[,{]/
    );
    assert.doesNotMatch(css, /#sample-deals/);
});

test("menubar CSS uses Avenir Next stack and warm chrome colors", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");

    assert.match(
        css,
        /--menu-font:\s*"Avenir Next",\s*"Segoe UI",\s*"Helvetica Neue",\s*sans-serif/
    );
    assert.match(css, /--menu-ink:\s*#1c1a16/);
    assert.match(css, /--menu-muted:\s*#5c574e/);
    assert.match(css, /--menu-line:\s*#d2cbbd/);
    assert.match(css, /--menu-accent-soft:\s*#dce8e3/);
    assert.match(css, /--menu-focus:\s*#3b7a6a/);
    assert.match(
        css,
        /\.menubar\s*\{[^}]*font-family:\s*var\(--menu-font\)/s
    );
    assert.match(
        css,
        /\.menu-label:hover,\s*\.menu\.is-open\s*>\s*\.menu-label\s*\{[^}]*background:\s*var\(--menu-accent-soft\)/s
    );
    assert.match(
        css,
        /\.menu-panel\s*\{[^}]*border:\s*1px\s+solid\s+var\(--menu-line\)/s
    );
    assert.match(
        css,
        /\.menu-panel\s*\{[^}]*box-shadow:\s*var\(--menu-shadow\)/s
    );
    assert.match(
        css,
        /\.menu-panel \[role=["']menuitem["']\]:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--menu-accent-soft\)/s
    );
    assert.match(
        css,
        /\.menu-panel \[role=["']menuitem["']\]:focus-visible\s*\{[^}]*background:\s*var\(--menu-accent-soft\)/s
    );
    assert.match(
        css,
        /\.menu-panel \[role=["']menuitem["']\]:focus-visible\s*\{[^}]*outline:\s*2px\s+solid\s+var\(--menu-focus\)/s
    );
    assert.doesNotMatch(
        css,
        /\.menu-panel \[role=["']menuitem["']\]:focus-visible\s*\{[^}]*outline:\s*none/s
    );
    assert.doesNotMatch(css, /\.menu-label:hover[\s\S]*?background:\s*#e8eef8/);
});

test("formatMenuShortcut treats ctrl like mod on non-Mac", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(ctx.formatMenuShortcut("ctrl+o", { mac: false }), "Ctrl+O");
    assert.equal(ctx.formatMenuShortcut("mod+o", { mac: false }), "Ctrl+O");
    assert.equal(ctx.formatMenuShortcut("ctrl+shift+z", { mac: false }), "Ctrl+Shift+Z");
    assert.equal(ctx.formatMenuShortcut("ctrl+o", { mac: true }), "⌘O");
});

test("showAboutDialog fills the About body with the product blurb", () => {
    const document = createMockDocument();
    const dialog = document.element("dds-about-dialog");
    dialog.showModal = () => {
        dialog.open = true;
    };
    const ctx = loadDdsWeb(document);

    ctx.showAboutDialog();

    assert.match(
        document.element("dds-about-body").textContent,
        /front end for DDS/
    );
    assert.match(
        document.element("dds-about-body").textContent,
        /Adam Wildavsky wrote this web front end/
    );
    assert.match(
        document.element("dds-about-body").textContent,
        /Bo Haglund wrote the original version of DDS/
    );
    assert.match(
        document.element("dds-about-body").textContent,
        /with able assistance from Cursor/
    );
});

test("showAboutDialog fallback open attribute keeps restore watch waiting", async () => {
    // Environments without showModal() only set the open attribute. Polling
    // dialog.open alone would restore focus immediately while the dialog is up.
    const document = createMockDocument();
    const dialog = document.element("dds-about-dialog");
    delete dialog.showModal;
    dialog.open = false;
    const { menubar, label, about } = attachDdsMenuForKeyboard(document);
    const ok = document.element("dds-about-ok");
    ok.focus = () => {
        document.activeElement = ok;
    };
    ok.addEventListener = () => {};
    ok.removeEventListener = () => {};
    label.addEventListener = () => {};
    label.removeEventListener = () => {};
    label.classList = {
        _names: new Set(),
        add(name) {
            this._names.add(name);
        },
        remove(name) {
            this._names.delete(name);
        },
        contains(name) {
            return this._names.has(name);
        },
    };
    about.blur = () => {
        if (document.activeElement === about) {
            document.activeElement = document.body;
        }
    };
    const ctx = loadDdsWeb(document);
    ctx.mountMenubar(menubar);
    menubar.dispatch("click", { target: label, preventDefault() {} });
    about.focus();

    menubar.dispatch("click", { target: about, preventDefault() {} });

    assert.equal(dialog.hasAttribute("open"), true);
    assert.equal(dialog.open, false);
    // Give the watch loop a couple of frames — focus must stay on OK.
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(document.activeElement && document.activeElement.id, "dds-about-ok");
    assert.equal(label.classList.contains("focus-visible-fallback"), false);

    dialog.removeAttribute("open");
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(document.activeElement, label);
});

/**
 * Attach an extra Edit/File menuitem to an attachDdsMenuForKeyboard fixture.
 */
function attachExtraMenuitem(document, fixture, item) {
    const { menubar, menu } = fixture;
    const oldContains = menu.contains.bind(menu);
    menu.contains = (node) => oldContains(node) || node === item;
    const oldMenubarContains = menubar.contains.bind(menubar);
    menubar.contains = (node) => oldMenubarContains(node) || node === item;
    item.focus = item.focus || (() => {
        document.activeElement = item;
    });
    item.closest = item.closest || ((selector) => {
        if (selector === '[role="menuitem"]' || selector === "[role=\"menuitem\"]") {
            return item;
        }
        if (selector === ".menu") {
            return menu;
        }
        return null;
    });
    return item;
}

test("anchor menu commands restore visible focus to their menu label after closing", () => {
    // External/FAQ links close the menu; leave focus on the visible label so
    // keyboard users are not stranded on a display:none menuitem.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const { menubar, menu, label, faq, panel } = attachDdsMenuForKeyboard(document);
    label.classList = {
        _names: new Set(),
        add(name) {
            this._names.add(name);
        },
        remove(name) {
            this._names.delete(name);
        },
        contains(name) {
            return this._names.has(name);
        },
    };
    label.addEventListener = () => {};
    label.removeEventListener = () => {};
    label.focus = () => {
        document.activeElement = label;
    };
    ctx.mountMenubar(menubar);
    menubar.dispatch("click", { target: label, preventDefault() {} });
    assert.equal(menu.classList.contains("is-open"), true);
    faq.focus();

    menubar.dispatch("click", { target: faq, preventDefault() {} });

    assert.equal(menu.classList.contains("is-open"), false);
    assert.equal(panel.hidden, true);
    assert.equal(document.activeElement, label);
    assert.equal(label.classList.contains("focus-visible-fallback"), true);
});

test("Clear Entries via the menu leaves focus on North spades for typing", () => {
    // clearTestData focuses North spades; the menubar must not steal focus
    // back onto the Edit label afterward.
    const document = createMockDocument({ north_spades: "AKQ" });
    const ctx = loadDdsWeb(document);
    const fixture = attachDdsMenuForKeyboard(document);
    const { menubar, menu, label } = fixture;
    const clear = attachExtraMenuitem(document, fixture, {
        id: "menu-clear",
        role: "menuitem",
        disabled: false,
        attributes: { role: "menuitem" },
        dataset: {},
    });
    ctx.mountMenubar(menubar);
    menubar.dispatch("click", { target: label, preventDefault() {} });
    assert.equal(menu.classList.contains("is-open"), true);
    clear.focus();

    menubar.dispatch("click", { target: clear, preventDefault() {} });

    assert.equal(menu.classList.contains("is-open"), false);
    assert.equal(document.element("north_spades").value, "");
    assert.equal(document.activeElement && document.activeElement.id, "north_spades");
});

test("Rotate Hands via the menu leaves focus on North spades for typing", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const fixture = attachDdsMenuForKeyboard(document);
    const { menubar, menu, label } = fixture;
    const rotate = attachExtraMenuitem(document, fixture, {
        id: "menu-rotate",
        role: "menuitem",
        disabled: false,
        attributes: { role: "menuitem" },
        dataset: {},
    });
    ctx.rotateClockwise = () => {};
    ctx.mountMenubar(menubar);
    menubar.dispatch("click", { target: label, preventDefault() {} });
    rotate.focus();

    menubar.dispatch("click", { target: rotate, preventDefault() {} });

    assert.equal(menu.classList.contains("is-open"), false);
    assert.equal(document.activeElement && document.activeElement.id, "north_spades");
});

test("Sample Deal via the menu leaves focus on North spades for typing", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const fixture = attachDdsMenuForKeyboard(document);
    const { menubar, menu, label } = fixture;
    const sample = attachExtraMenuitem(document, fixture, {
        id: "menu-sample-part-score",
        role: "menuitem",
        disabled: false,
        attributes: { role: "menuitem" },
        dataset: { sampleId: "part_score" },
    });
    ctx.loadSampleDealById = () => {};
    ctx.mountMenubar(menubar);
    menubar.dispatch("click", { target: label, preventDefault() {} });
    sample.focus();

    menubar.dispatch("click", { target: sample, preventDefault() {} });

    assert.equal(menu.classList.contains("is-open"), false);
    assert.equal(document.activeElement && document.activeElement.id, "north_spades");
});

test("opening About from the menu restores visible focus to the DDS label on close", async () => {
    // Arrange: activating About… closes the menu first. If return focus stays
    // on the hidden menuitem (or is restored without focusVisible), OK/Escape
    // leaves no visible keyboard focus. When no suit input was focused first,
    // land on the DDS label.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const { menubar, menu, label, about, panel } = attachDdsMenuForKeyboard(document);
    const dialog = document.element("dds-about-dialog");
    const closeListeners = [];
    dialog.addEventListener = (type, listener) => {
        if (type === "close") {
            closeListeners.push(listener);
        }
    };
    dialog.removeEventListener = (type, listener) => {
        if (type === "close") {
            const idx = closeListeners.indexOf(listener);
            if (idx >= 0) {
                closeListeners.splice(idx, 1);
            }
        }
    };
    const ok = document.element("dds-about-ok");
    ok.blur = () => {
        if (document.activeElement === ok) {
            document.activeElement = document.body;
        }
    };
    about.blur = () => {
        if (document.activeElement === about) {
            document.activeElement = document.body;
        }
    };
    dialog.showModal = () => {
        dialog.open = true;
        // Mimic autofocus moving into the dialog.
        document.activeElement = ok;
    };
    dialog.close = () => {
        dialog.open = false;
        for (const listener of closeListeners.slice()) {
            listener();
        }
    };
    let focusOpts = null;
    label.focus = (opts) => {
        focusOpts = opts || null;
        document.activeElement = label;
    };
    ok.focus = (opts) => {
        document.activeElement = ok;
        if (opts && opts.focusVisible && ok.classList && ok.classList.add) {
            ok.classList.add("focus-visible-fallback");
        }
    };
    ok.classList = {
        _names: new Set(),
        add(name) {
            this._names.add(name);
        },
        remove(name) {
            this._names.delete(name);
        },
        contains(name) {
            return this._names.has(name);
        },
    };
    ok.addEventListener = () => {};
    ok.removeEventListener = () => {};

    label.classList = {
        _names: new Set(),
        add(name) {
            this._names.add(name);
        },
        remove(name) {
            this._names.delete(name);
        },
        contains(name) {
            return this._names.has(name);
        },
    };
    const blurListeners = [];
    label.addEventListener = (type, listener) => {
        if (type === "blur") {
            blurListeners.push(listener);
        }
    };
    label.removeEventListener = (type, listener) => {
        if (type === "blur") {
            const idx = blurListeners.indexOf(listener);
            if (idx >= 0) {
                blurListeners.splice(idx, 1);
            }
        }
    };
    ctx.mountMenubar(menubar);
    menubar.dispatch("click", {
        target: label,
        preventDefault() {},
    });
    assert.equal(menu.classList.contains("is-open"), true);
    about.focus();

    // Act: open About, then dismiss (OK / Escape both fire close).
    menubar.dispatch("click", {
        target: about,
        preventDefault() {},
    });
    assert.equal(menu.classList.contains("is-open"), false);
    assert.equal(panel.hidden, true);
    assert.equal(dialog.open, true);
    // While open, focus should be on OK with a visible ring — not on DDS behind
    // the dialog, and not on the hidden About menuitem.
    assert.equal(document.activeElement && document.activeElement.id, "dds-about-ok");
    assert.equal(label.classList.contains("focus-visible-fallback"), false);

    dialog.close();
    // close schedules restore on setTimeout(0).
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Assert: visible keyboard focus returns to the DDS menu label.
    assert.equal(document.activeElement, label);
    assert.equal(focusOpts && focusOpts.focusVisible, true);
    assert.equal(label.classList.contains("focus-visible-fallback"), true);
});

test("dismissing About restores the prior suit input so typing matches the caret", async () => {
    // Arrange: user was editing North spades, opened About from the menu, then
    // dismissed. Focus must return to that suit input (not the DDS label) so the
    // blinking hand-caret and keypresses agree.
    const document = createMockDocument({ north_spades: "A" });
    const ctx = loadDdsWeb(document);
    ctx.pageLoad();
    const input = document.element("north_spades");
    input.focus();
    input.setSelectionRange(1, 1);
    ctx.updateHandCardDisplays(ctx.collectHands());
    assert.match(document.element("north_spades_cards").innerHTML, /hand-caret/);

    const { menubar, label, about } = attachDdsMenuForKeyboard(document);
    const dialog = document.element("dds-about-dialog");
    const closeListeners = [];
    dialog.addEventListener = (type, listener) => {
        if (type === "close") {
            closeListeners.push(listener);
        }
    };
    dialog.removeEventListener = (type, listener) => {
        if (type === "close") {
            const idx = closeListeners.indexOf(listener);
            if (idx >= 0) {
                closeListeners.splice(idx, 1);
            }
        }
    };
    const ok = document.element("dds-about-ok");
    ok.blur = () => {
        if (document.activeElement === ok) {
            document.activeElement = document.body;
        }
    };
    about.blur = () => {
        if (document.activeElement === about) {
            document.activeElement = document.body;
        }
    };
    input.blur = () => {
        if (document.activeElement === input) {
            document.activeElement = document.body;
        }
    };
    dialog.showModal = () => {
        dialog.open = true;
        document.activeElement = ok;
    };
    dialog.close = () => {
        dialog.open = false;
        for (const listener of closeListeners.slice()) {
            listener();
        }
    };
    label.focus = () => {
        document.activeElement = label;
    };
    ok.focus = () => {
        document.activeElement = ok;
    };
    ok.addEventListener = () => {};
    ok.removeEventListener = () => {};
    label.addEventListener = () => {};
    label.removeEventListener = () => {};
    label.classList = {
        _names: new Set(),
        add(name) {
            this._names.add(name);
        },
        remove(name) {
            this._names.delete(name);
        },
        contains(name) {
            return this._names.has(name);
        },
    };

    ctx.mountMenubar(menubar);
    // Open DDS menu from the suit input (blur remembers last hand focus).
    document.dispatch("focusin", {});
    menubar.dispatch("click", { target: label, preventDefault() {} });
    label.focus();
    document.dispatch("focusin", {});
    about.focus();
    menubar.dispatch("click", { target: about, preventDefault() {} });
    assert.equal(dialog.open, true);

    // Act
    dialog.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Allow reassert + caret sync timers.
    await new Promise((resolve) => setTimeout(resolve, 60));

    // Assert: back on the suit input with a live caret (keys would insert pips).
    assert.equal(document.activeElement, input);
    assert.match(document.element("north_spades_cards").innerHTML, /hand-caret/);
});

test("selecting Sample Deals opens its submenu automatically", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const panel = document.element("menu-sample-deals-panel");
    const trigger = document.element("menu-sample-deals");
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");

    // Act: open via the same helper the menubar uses when Sample Deals is selected.
    ctx.setSampleSubmenuOpen(true);

    assert.equal(panel.hidden, false);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");

    // Selecting again stays open (does not toggle closed).
    ctx.setSampleSubmenuOpen(true);
    assert.equal(panel.hidden, false);
});

test("Sample Deals submenu expands under its parent in CSS", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    assert.match(css, /\.menu-submenu\s*\{[^}]*position:\s*static/s);
    assert.doesNotMatch(css, /\.menu-submenu\s*\{[^}]*left:\s*100%/s);
});

/**
 * Build a minimal DDS-menu tree on the mock menubar for keyboard tests.
 * Returns { menubar, label, about, faq }.
 */
function attachDdsMenuForKeyboard(document) {
    const menubar = document.element("menubar");
    const label = {
        className: "menu-label",
        attributes: { "aria-expanded": "false", "aria-haspopup": "menu" },
        focus() {
            document.activeElement = this;
        },
        setAttribute(name, value) {
            this.attributes[name] = String(value);
        },
        getAttribute(name) {
            return Object.prototype.hasOwnProperty.call(this.attributes, name)
                ? this.attributes[name]
                : null;
        },
        closest(selector) {
            if (selector === ".menu-label") {
                return this;
            }
            if (selector === ".menu") {
                return menu;
            }
            return null;
        },
    };
    const about = {
        id: "menu-about",
        role: "menuitem",
        disabled: false,
        attributes: { role: "menuitem" },
        focus() {
            document.activeElement = this;
        },
        setAttribute(name, value) {
            this.attributes[name] = String(value);
        },
        getAttribute(name) {
            return this.attributes[name] ?? null;
        },
        closest(selector) {
            if (selector === '[role="menuitem"]' || selector === "[role=\"menuitem\"]") {
                return this;
            }
            if (selector === ".menu") {
                return menu;
            }
            return null;
        },
        dataset: {},
    };
    const faq = {
        id: "menu-how-to",
        role: "menuitem",
        disabled: false,
        href: "dds_web_faq.html",
        attributes: { role: "menuitem" },
        focus() {
            document.activeElement = this;
        },
        setAttribute(name, value) {
            this.attributes[name] = String(value);
        },
        getAttribute(name) {
            return this.attributes[name] ?? null;
        },
        closest(selector) {
            if (selector === '[role="menuitem"]' || selector === "[role=\"menuitem\"]") {
                return this;
            }
            if (selector === ".menu") {
                return menu;
            }
            return null;
        },
        dataset: {},
    };
    const panel = {
        className: "menu-panel",
        hidden: true,
        role: "menu",
        querySelectorAll(selector) {
            if (selector === '[role="menuitem"]' || selector === "[role=\"menuitem\"]") {
                return [about, faq];
            }
            return [];
        },
        contains(node) {
            return node === about || node === faq;
        },
    };
    const menu = {
        className: "menu",
        classList: {
            _open: false,
            contains(name) {
                return name === "is-open" ? this._open : false;
            },
            toggle(name, force) {
                if (name === "is-open") {
                    this._open = !!force;
                }
            },
            add(name) {
                if (name === "is-open") {
                    this._open = true;
                }
            },
            remove(name) {
                if (name === "is-open") {
                    this._open = false;
                }
            },
        },
        querySelector(selector) {
            if (selector === ".menu-panel:not(.menu-submenu)" || selector === ".menu-panel") {
                return panel;
            }
            if (selector === ".menu-label") {
                return label;
            }
            if (selector === ".menu-submenu" || selector === "#menu-sample-deals") {
                return null;
            }
            return null;
        },
        contains(node) {
            return node === label || node === about || node === faq || node === panel;
        },
    };
    // classList.toggle on menu uses menu.classList — bind _open to menu
    menu.classList.toggle = function (name, force) {
        if (name === "is-open") {
            this._open = force === undefined ? !this._open : !!force;
            menu.classList._open = this._open;
        }
    };
    menu.classList.contains = function (name) {
        return name === "is-open" ? this._open : false;
    };

    menubar.querySelectorAll = (selector) => {
        if (selector === ".menu") {
            return [menu];
        }
        return [];
    };
    menubar.querySelector = (selector) => {
        if (selector === ".menu" || selector === '[data-menu="dds"]') {
            return menu;
        }
        return null;
    };
    menubar.contains = (node) =>
        node === menubar
        || node === label
        || node === about
        || node === faq
        || node === panel
        || menu.contains(node);
    menubar.addEventListener = document.addEventListener.bind(document);
    // Re-route menubar listeners onto the document mock's element map via a local map.
    const localListeners = new Map();
    menubar.addEventListener = (type, listener) => {
        const list = localListeners.get(type) ?? [];
        list.push(listener);
        localListeners.set(type, list);
    };
    menubar.removeEventListener = (type, listener) => {
        const list = localListeners.get(type) ?? [];
        localListeners.set(
            type,
            list.filter((fn) => fn !== listener)
        );
    };
    menubar.dispatch = (type, event) => {
        for (const listener of localListeners.get(type) ?? []) {
            listener(event);
        }
    };

    return { menubar, menu, label, panel, about, faq };
}

test("Escape closes the open menu and restores focus to its label", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const { menubar, menu, label, panel, about } = attachDdsMenuForKeyboard(document);

    ctx.mountMenubar(menubar);
    // Open as a click on the DDS label would.
    menubar.dispatch("click", {
        target: label,
        preventDefault() {},
    });
    assert.equal(menu.classList.contains("is-open"), true);
    assert.equal(panel.hidden, false);

    about.focus();
    document.dispatch("keydown", {
        key: "Escape",
        preventDefault() {},
    });

    assert.equal(menu.classList.contains("is-open"), false);
    assert.equal(document.activeElement, label);
});

test("ArrowDown moves focus between menuitems in the open menu", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const { menubar, label, about, faq } = attachDdsMenuForKeyboard(document);

    ctx.mountMenubar(menubar);
    menubar.dispatch("click", {
        target: label,
        preventDefault() {},
    });
    about.focus();

    document.dispatch("keydown", {
        key: "ArrowDown",
        preventDefault() {},
    });
    assert.equal(document.activeElement, faq);

    document.dispatch("keydown", {
        key: "ArrowDown",
        preventDefault() {},
    });
    assert.equal(document.activeElement, about);
});

test("ArrowDown on another menu label opens that menu instead of the prior panel", () => {
    // Open DDS, move focus to the File label, then ArrowDown must open File
    // (not jump back into DDS → About).
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const dds = attachDdsMenuForKeyboard(document);
    const fileLabel = {
        className: "menu-label",
        attributes: { "aria-expanded": "false", "aria-haspopup": "menu" },
        focus() {
            document.activeElement = this;
        },
        setAttribute(name, value) {
            this.attributes[name] = String(value);
        },
        getAttribute(name) {
            return Object.prototype.hasOwnProperty.call(this.attributes, name)
                ? this.attributes[name]
                : null;
        },
        closest() {
            return null;
        },
    };
    const importItem = {
        id: "menu-import-deals",
        role: "menuitem",
        disabled: false,
        attributes: { role: "menuitem" },
        dataset: {},
        focus() {
            document.activeElement = this;
        },
        closest(selector) {
            if (selector === '[role="menuitem"]' || selector === "[role=\"menuitem\"]") {
                return this;
            }
            if (selector === ".menu") {
                return fileMenu;
            }
            return null;
        },
    };
    const filePanel = {
        className: "menu-panel",
        hidden: true,
        role: "menu",
        querySelectorAll(selector) {
            if (selector === '[role="menuitem"]' || selector === "[role=\"menuitem\"]") {
                return [importItem];
            }
            return [];
        },
        contains(node) {
            return node === importItem;
        },
    };
    const fileMenu = {
        className: "menu",
        classList: {
            _open: false,
            contains(name) {
                return name === "is-open" ? this._open : false;
            },
            toggle(name, force) {
                if (name === "is-open") {
                    this._open = !!force;
                }
            },
            add(name) {
                if (name === "is-open") {
                    this._open = true;
                }
            },
            remove(name) {
                if (name === "is-open") {
                    this._open = false;
                }
            },
        },
        querySelector(selector) {
            if (
                selector === ".menu-panel:not(.menu-submenu)"
                || selector === ".menu-panel"
            ) {
                return filePanel;
            }
            if (selector === ".menu-label") {
                return fileLabel;
            }
            return null;
        },
        contains(node) {
            return node === fileLabel || node === importItem || node === filePanel;
        },
    };
    fileMenu.classList.toggle = function (name, force) {
        if (name === "is-open") {
            this._open = force === undefined ? !this._open : !!force;
            fileMenu.classList._open = this._open;
        }
    };
    fileMenu.classList.contains = function (name) {
        return name === "is-open" ? this._open : false;
    };
    fileLabel.closest = (selector) => {
        if (selector === ".menu-label") {
            return fileLabel;
        }
        if (selector === ".menu") {
            return fileMenu;
        }
        return null;
    };

    const { menubar, menu: ddsMenu, label: ddsLabel, about } = dds;
    const oldQueryAll = menubar.querySelectorAll;
    menubar.querySelectorAll = (selector) => {
        if (selector === ".menu") {
            return [ddsMenu, fileMenu];
        }
        return oldQueryAll.call(menubar, selector);
    };
    const oldContains = menubar.contains;
    menubar.contains = (node) =>
        oldContains(node)
        || node === fileLabel
        || node === importItem
        || node === filePanel
        || fileMenu.contains(node);

    ctx.mountMenubar(menubar);
    menubar.dispatch("click", { target: ddsLabel, preventDefault() {} });
    assert.equal(ddsMenu.classList.contains("is-open"), true);
    about.focus();
    fileLabel.focus();
    assert.equal(document.activeElement, fileLabel);

    document.dispatch("keydown", {
        key: "ArrowDown",
        preventDefault() {},
    });

    assert.equal(ddsMenu.classList.contains("is-open"), false);
    assert.equal(fileMenu.classList.contains("is-open"), true);
    assert.equal(filePanel.hidden, false);
    assert.equal(document.activeElement, importItem);
});

test("Escape does nothing when no menu is open so dialogs can dismiss", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const { menubar } = attachDdsMenuForKeyboard(document);
    // Match HTML: Sample Deals panel starts hidden / collapsed.
    document.element("menu-sample-deals-panel").hidden = true;
    document.element("menu-sample-deals").setAttribute("aria-expanded", "false");
    ctx.mountMenubar(menubar);

    let prevented = false;
    document.dispatch("keydown", {
        key: "Escape",
        preventDefault() {
            prevented = true;
        },
    });
    assert.equal(prevented, false);
});

test("Arrow keys are ignored when focus is outside the open menubar", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const { menubar, menu, label, about, faq } = attachDdsMenuForKeyboard(document);
    ctx.mountMenubar(menubar);
    menubar.dispatch("click", {
        target: label,
        preventDefault() {},
    });
    assert.equal(menu.classList.contains("is-open"), true);

    // Focus leaves the menubar (e.g. Tab into a hand input).
    const outside = document.element("north_spades");
    outside.focus();

    document.dispatch("keydown", {
        key: "ArrowDown",
        preventDefault() {},
    });
    assert.equal(document.activeElement, outside);
    assert.notEqual(document.activeElement, faq);
    assert.notEqual(document.activeElement, about);
});

test("dds_web html does not cache-bust css or js with query params", () => {
    // Arrange
    const here = dirname(fileURLToPath(import.meta.url));
    const html = readFileSync(join(here, "..", "dds_web.html"), "utf8");

    // Assert: plain asset URLs; deploy/HTTP caching is enough for DDS Web.
    assert.match(html, /href="dds_web\.css"/);
    assert.match(html, /src="dds_web\.js"/);
    assert.doesNotMatch(html, /dds_web\.(css|js)\?/);
});

test("undeployed cards live in the hand diagram center in four suit rows", () => {
    // Arrange
    const here = dirname(fileURLToPath(import.meta.url));
    const html = readFileSync(join(here, "..", "dds_web.html"), "utf8");
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");

    // Assert: deck-status is the direct child of the center filler (not
    // below the diagram). Match opening tags only — a non-greedy </div>
    // stops at #deck-status's closer and misses nested structure.
    assert.match(
        html,
        /<div class="[^"]*grid-filler-center[^"]*"[^>]*>\s*<div id="deck-status"/
    );
    assert.doesNotMatch(
        html,
        /<div class="[^"]*grid-filler-center[^"]*"[^>]*aria-hidden="true"/
    );
    assert.equal(
        (html.match(/id="deck-status"/g) || []).length,
        1,
        "deck-status appears once"
    );
    assert.match(
        html,
        /id="deck-status"[^>]*role="group"[^>]*aria-label="Cards not yet entered in the diagram"|id="deck-status"[^>]*aria-label="Cards not yet entered in the diagram"[^>]*role="group"/
    );

    assert.match(
        css,
        /#deck-status\s*\{[^}]*flex-direction:\s*column/s
    );
    assert.match(css, /\.deck-suit-row\s*\{/s);
    assert.match(css, /\.grid-item\.grid-filler-center\s*\{/s);
    // Same middle column as N/S: left-align with their suit symbols, do not
    // horizontally center the undeployed strip inside the cell.
    assert.match(
        css,
        /\.grid-item\.grid-filler-center\s*\{[^}]*justify-content:\s*flex-start/s
    );
    assert.doesNotMatch(
        css,
        /\.grid-item\.grid-filler-center\s*\{[^}]*justify-content:\s*center/s
    );
    // Inherit the diagram rem base so .hand-card 0.72em chrome matches N/S.
    assert.match(
        css,
        /\.grid-item\.grid-filler-center\s*\{[^}]*font-size:\s*1em/s
    );
    assert.doesNotMatch(css, /\.deck-card\s*\{/);
});

test("undeployedCardHtml matches dealt hand-card button chrome", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const card = new ctx.Card("hearts", "A");

    const html = ctx.undeployedCardHtml(card);

    assert.match(html, /<button\b/);
    assert.match(html, /type="button"/);
    assert.match(html, /class="hand-card"/);
    assert.match(html, /draggable="true"/);
    assert.match(html, /data-card="HA"/);
    assert.match(html, />A<\/button>/);
    assert.doesNotMatch(html, /data-direction=/);
    assert.doesNotMatch(html, /deck-card/);
    // Buttons must not be aria-hidden while remaining focusable (tabindex=-1).
    assert.doesNotMatch(html, /aria-hidden=/);
    assert.match(html, /tabindex="-1"/);
    // Suit+pip name like dealt cards; "Undeployed" replaces seat so identical
    // pips across suits are distinguishable to assistive tech.
    assert.match(html, /aria-label="Undeployed heart ace"/);
    assert.equal(ctx.handCardAriaLabel("undeployed", card), "Undeployed heart ace");
});

test("Card.fromKey accepts a two-character key and normalizes case", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const card = ctx.Card.fromKey("sa");

    assert.equal(card.suit, "spades");
    assert.equal(card.pip, "A");
    assert.equal(card.key(), "SA");
});

test("Card.fromKey rejects malformed keys", () => {
    const ctx = loadDdsWeb(createMockDocument());

    assert.throws(() => ctx.Card.fromKey("SAX"));
    assert.throws(() => ctx.Card.fromKey("S"));
    assert.throws(() => ctx.Card.fromKey(""));
    assert.throws(() => ctx.Card.fromKey(null));
    assert.throws(() => ctx.Card.fromKey(undefined));
    assert.throws(() => ctx.Card.fromKey(42));
});

test("Card rejects invalid suit or pip", () => {
    const ctx = loadDdsWeb(createMockDocument());

    assert.throws(() => new ctx.Card("not-a-suit", "A"));
    assert.throws(() => new ctx.Card("spades", "X"));
    assert.throws(() => new ctx.Card("spades", "\"&<>'"));
    assert.throws(() => ctx.Card.fromKey("XX"));
});

test("addCardToHand inserts a pip in high-to-low order", () => {
    const document = createMockDocument({ north_spades: "AK" });
    const ctx = loadDdsWeb(document);

    // Out-of-order inserts must still yield sorted high→low; appending would not.
    for (const pip of ["5", "2", "Q", "T", "7"]) {
        assert.equal(ctx.addCardToHand("north", new ctx.Card("spades", pip)), true);
    }
    assert.equal(document.element("north_spades").value, "AKQT752");
});

test("addCardToHand inserts between existing ranks", () => {
    const document = createMockDocument({ north_spades: "AQ" });
    const ctx = loadDdsWeb(document);

    assert.equal(ctx.addCardToHand("north", new ctx.Card("spades", "K")), true);
    assert.equal(document.element("north_spades").value, "AKQ");
});

test("addCardToHand rejects a card already present in any hand", () => {
    const document = createMockDocument({
        north_spades: "A",
        east_hearts: "K",
    });
    const ctx = loadDdsWeb(document);

    assert.equal(ctx.addCardToHand("south", new ctx.Card("spades", "A")), false);
    assert.equal(document.element("south_spades").value, "");
    assert.equal(document.element("north_spades").value, "A");

    assert.equal(ctx.addCardToHand("west", new ctx.Card("hearts", "K")), false);
    assert.equal(document.element("west_hearts").value, "");
    assert.equal(document.element("east_hearts").value, "K");
});

test("handCardCount sums suit inputs without rebuilding every hand", () => {
    const document = createMockDocument({
        north_spades: "AKQ",
        north_hearts: "JT9",
        north_diamonds: "87",
        north_clubs: "65432",
        east_spades: "T",
    });
    const ctx = loadDdsWeb(document);
    let collectCalls = 0;
    const originalCollect = ctx.collectHands;
    ctx.collectHands = (...args) => {
        collectCalls += 1;
        return originalCollect(...args);
    };

    assert.equal(ctx.handCardCount("north"), 13);
    assert.equal(ctx.handCardCount("east"), 1);
    assert.equal(ctx.handCardCount("south"), 0);
    assert.equal(collectCalls, 0);
});

test("removeCardFromHand deletes a matching pip and leaves remaining ranks ordered", () => {
    const document = createMockDocument({ north_spades: "AKQ" });
    const ctx = loadDdsWeb(document);

    assert.equal(ctx.removeCardFromHand("north", new ctx.Card("spades", "A")), true);
    assert.equal(document.element("north_spades").value, "KQ");
    assert.equal(ctx.removeCardFromHand("north", new ctx.Card("spades", "A")), false);
    assert.equal(document.element("north_spades").value, "KQ");
});

test("undeployCard removes the card from every hand", () => {
    const document = createMockDocument({
        north_spades: "A",
        east_hearts: "K",
    });
    const ctx = loadDdsWeb(document);

    assert.equal(ctx.undeployCard(new ctx.Card("spades", "A")), true);
    assert.equal(document.element("north_spades").value, "");
    assert.equal(document.element("east_hearts").value, "K");
});

test("moveCardToHand moves from undeployed into a hand in rank order", () => {
    const document = createMockDocument({ north_spades: "AQ" });
    const ctx = loadDdsWeb(document);

    assert.equal(ctx.moveCardToHand(new ctx.Card("spades", "K"), "north"), true);
    assert.equal(document.element("north_spades").value, "AKQ");
});

test("moveCardToHand moves a card between hands", () => {
    const document = createMockDocument({ north_spades: "AQ", east_spades: "K" });
    const ctx = loadDdsWeb(document);

    assert.equal(ctx.moveCardToHand(new ctx.Card("spades", "A"), "east"), true);
    assert.equal(document.element("north_spades").value, "Q");
    assert.equal(document.element("east_spades").value, "AK");
});

test("moveCardToHand is a no-op when the card is already in the target hand", () => {
    const document = createMockDocument({ north_spades: "AKQ" });
    const ctx = loadDdsWeb(document);

    assert.equal(ctx.moveCardToHand(new ctx.Card("spades", "A"), "north"), true);
    assert.equal(document.element("north_spades").value, "AKQ");
});

test("moveCardToHand rejects a drop onto a full 13-card hand from outside", () => {
    const document = createMockDocument({
        north_spades: "AKQJT98765432",
        east_hearts: "A",
    });
    const ctx = loadDdsWeb(document);

    assert.equal(ctx.moveCardToHand(new ctx.Card("hearts", "A"), "north"), false);
    assert.equal(document.element("north_spades").value, "AKQJT98765432");
    assert.equal(document.element("north_hearts").value, "");
    assert.equal(document.element("east_hearts").value, "A");
});

test("handleHandCardMouseDown does not preventDefault so HTML5 drag can start", () => {
    const ctx = loadDdsWeb(createMockDocument());
    let prevented = false;

    ctx.handleHandCardMouseDown({
        target: {
            closest(selector) {
                return selector === ".hand-card" ? {} : null;
            },
        },
        preventDefault() {
            prevented = true;
        },
    });

    assert.equal(prevented, false);
});

test("handleCardDragStart sets the card payload and dragging class", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const button = {
        className: "hand-card",
        classList: {
            add(name) {
                button.className += " " + name;
            },
            remove() {},
            contains() {
                return false;
            },
        },
        getAttribute(name) {
            if (name === "data-card") {
                return "SA";
            }
            if (name === "data-direction") {
                return "north";
            }
            return null;
        },
    };
    let stored = null;
    const event = {
        target: {
            closest(selector) {
                return selector === ".hand-card" ? button : null;
            },
        },
        dataTransfer: {
            setData(type, value) {
                stored = { type, value };
            },
            effectAllowed: "none",
        },
    };

    ctx.handleCardDragStart(event);

    assert.equal(stored.type, "application/x-dds-card");
    assert.deepEqual(JSON.parse(stored.value), {
        key: "SA",
        sourceDirection: "north",
    });
    assert.equal(event.dataTransfer.effectAllowed, "move");
    assert.match(button.className, /hand-card-dragging/);
});

test("handleCardDragOver accepts a drop on a hand that is not full", () => {
    const document = createMockDocument({ north_spades: "A" });
    const ctx = loadDdsWeb(document);
    let prevented = false;
    let dropEffect = "none";
    const hand = {
        classList: {
            add() {},
            remove() {},
            contains() {
                return false;
            },
        },
        className: "grid-item hand-north",
    };
    const sourceButton = {
        className: "hand-card",
        classList: {
            add() {},
            remove() {},
            contains() {
                return false;
            },
        },
        getAttribute(name) {
            if (name === "data-card") {
                return "SK";
            }
            return null;
        },
    };

    ctx.handleCardDragStart({
        target: {
            closest(selector) {
                return selector === ".hand-card" ? sourceButton : null;
            },
        },
        dataTransfer: {
            setData() {},
            effectAllowed: "none",
        },
    });

    ctx.handleCardDragOver({
        preventDefault() {
            prevented = true;
        },
        dataTransfer: {
            types: ["application/x-dds-card"],
            getData() {
                return "";
            },
            set dropEffect(value) {
                dropEffect = value;
            },
            get dropEffect() {
                return dropEffect;
            },
        },
        target: {
            closest(selector) {
                if (selector === ".hand-north") {
                    return hand;
                }
                return null;
            },
        },
    });

    assert.equal(prevented, true);
    assert.equal(dropEffect, "move");
});

test("handleCardDrop moves an undeployed card onto a hand in rank order", () => {
    const document = createMockDocument({ north_spades: "AK" });
    const ctx = loadDdsWeb(document);
    const targetCard = {
        getAttribute(name) {
            if (name === "data-card") {
                return "SK";
            }
            if (name === "data-direction") {
                return "north";
            }
            if (name === "data-index") {
                return "1";
            }
            return null;
        },
        getBoundingClientRect() {
            return { left: 100, width: 20 };
        },
    };
    const hand = {
        className: "grid-item hand-north",
        classList: { add() {}, remove() {}, contains() { return false; } },
    };

    ctx.handleCardDrop({
        preventDefault() {},
        clientX: 105,
        dataTransfer: {
            getData(type) {
                assert.equal(type, "application/x-dds-card");
                return JSON.stringify({ key: "SQ", sourceDirection: null });
            },
        },
        target: {
            closest(selector) {
                if (selector === ".hand-card") {
                    return targetCard;
                }
                if (
                    selector === ".hand-north, .hand-east, .hand-south, .hand-west" ||
                    selector === ".hand-north"
                ) {
                    return hand;
                }
                return null;
            },
        },
    });

    // Drop position is ignored; Q sorts between K and … → AKQ
    assert.equal(document.element("north_spades").value, "AKQ");
});

test("handleCardDrop is a no-op when a card is dropped back on its hand", () => {
    const document = createMockDocument({ north_spades: "AKQ" });
    const ctx = loadDdsWeb(document);
    const hand = {
        className: "grid-item hand-north",
        classList: { add() {}, remove() {}, contains() { return false; } },
    };

    ctx.handleCardDrop({
        preventDefault() {},
        dataTransfer: {
            getData() {
                return JSON.stringify({ key: "SA", sourceDirection: "north" });
            },
        },
        target: {
            closest(selector) {
                if (selector === ".hand-north") {
                    return hand;
                }
                return null;
            },
        },
    });

    assert.equal(document.element("north_spades").value, "AKQ");
});

test("handleCardDrop undeploys a card dropped on the center", () => {
    const document = createMockDocument({ north_spades: "A" });
    const ctx = loadDdsWeb(document);
    const center = {
        className: "grid-item grid-filler grid-filler-center",
        id: "deck-status",
        classList: { add() {}, remove() {}, contains() { return false; } },
    };

    ctx.handleCardDrop({
        preventDefault() {},
        dataTransfer: {
            getData() {
                return JSON.stringify({ key: "SA", sourceDirection: "north" });
            },
        },
        target: {
            closest(selector) {
                if (
                    selector === "#deck-status, .grid-filler-center" ||
                    selector === "#deck-status" ||
                    selector === ".grid-filler-center"
                ) {
                    return center;
                }
                return null;
            },
        },
    });

    assert.equal(document.element("north_spades").value, "");
});

test("handleCardDrop rejects dropping onto a full hand from outside", () => {
    const document = createMockDocument({
        north_spades: "AKQJT98765432",
        east_hearts: "A",
    });
    const ctx = loadDdsWeb(document);
    const hand = {
        className: "grid-item hand-north",
        classList: { add() {}, remove() {}, contains() { return false; } },
    };

    ctx.handleCardDrop({
        preventDefault() {},
        dataTransfer: {
            getData() {
                return JSON.stringify({ key: "HA", sourceDirection: "east" });
            },
        },
        target: {
            closest(selector) {
                if (
                    selector === ".hand-north, .hand-east, .hand-south, .hand-west" ||
                    selector === ".hand-north"
                ) {
                    return hand;
                }
                return null;
            },
        },
    });

    assert.equal(document.element("north_hearts").value, "");
    assert.equal(document.element("east_hearts").value, "A");
});

test("handleCardDragOver ignores invalid drag payload keys", () => {
    const ctx = loadDdsWeb(createMockDocument());
    let dropEffect = "move";

    assert.doesNotThrow(() => {
        ctx.handleCardDragOver({
            preventDefault() {},
            dataTransfer: {
                getData() {
                    return JSON.stringify({ key: "XX" });
                },
                get dropEffect() {
                    return dropEffect;
                },
                set dropEffect(value) {
                    dropEffect = value;
                },
            },
            target: {
                closest() {
                    return null;
                },
            },
        });
    });

    assert.equal(dropEffect, "none");
});

test("handleCardDrop ignores invalid drag payload keys", () => {
    const document = createMockDocument({ north_spades: "A" });
    const ctx = loadDdsWeb(document);

    assert.doesNotThrow(() => {
        ctx.handleCardDrop({
            preventDefault() {},
            dataTransfer: {
                getData() {
                    return JSON.stringify({ key: "XX" });
                },
            },
            target: {
                closest() {
                    return null;
                },
            },
        });
    });

    assert.equal(document.element("north_spades").value, "A");
});

test("pageLoad wires card drag-and-drop listeners", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const types = [];
    const original = document.addEventListener.bind(document);
    document.addEventListener = (type, listener) => {
        types.push(type);
        original(type, listener);
    };

    ctx.pageLoad();

    for (const type of ["dragstart", "dragover", "drop", "dragend", "dragleave"]) {
        assert.ok(types.includes(type), "pageLoad listens for " + type);
    }
});

test("card drag CSS provides grab cursor and drop-target affordances", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");

    assert.match(css, /\.hand-card\[draggable="true"\]\s*\{[^}]*cursor:\s*grab/s);
    assert.match(css, /\.hand-card-dragging\s*\{/s);
    assert.match(css, /\.drop-target-active\s*\{/s);
});

test("result table lives in the hand diagram southeast corner", () => {
    // Arrange
    const here = dirname(fileURLToPath(import.meta.url));
    const html = readFileSync(join(here, "..", "dds_web.html"), "utf8");
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");

    // Assert: table is a child of the SE filler cell, not below the diagram.
    const seOpen = html.match(
        /<div class="[^"]*grid-filler-se[^"]*"[^>]*>/
    );
    assert.ok(seOpen, "southeast filler cell present");
    const afterSe = html.slice(html.indexOf(seOpen[0]) + seOpen[0].length);
    // Hint sits above the table inside the SE cell.
    assert.match(
        afterSe,
        /id="result-table-hint"[^>]*class="[^"]*result-table-hint[^"]*"[^>]*\bhidden\b/
    );
    assert.match(
        afterSe,
        /result-table-hint[\s\S]*?id="result-table"/
    );
    assert.match(afterSe, /id="result-table"/);
    // Solve status (Computing… / wall time / errors) sits under the table in
    // the SE cell so it is visible next to the results users are watching.
    assert.match(
        afterSe,
        /id="result-table"[\s\S]*?<p\b[^>]*\bid="result"[^>]*>/
    );
    assert.match(
        afterSe,
        /<p\b[^>]*\bid="result"[^>]*\baria-live="polite"/
    );
    // Only one #result, and it is not left below the diagram.
    assert.equal((html.match(/\bid="result"/g) || []).length, 1);
    assert.doesNotMatch(
        html.slice(html.indexOf("</div>\n    </div>\n    </div>")),
        /id="result"/
    );
    // SE cell must be readable (not aria-hidden) and sized for the table.
    assert.doesNotMatch(seOpen[0], /aria-hidden="true"/);
    assert.match(css, /\.grid-item\.grid-filler-se\s*\{[^}]*font-size:/s);
    assert.match(css, /\.grid-item\.grid-filler-se\s*\{[^}]*flex-direction:\s*column/s);
    assert.match(css, /\.result-table-hint\s*\{/s);
    assert.match(css, /#result\s*\{/s);
});

test("contract status lives in the hand diagram northeast corner", () => {
    // Arrange
    const here = dirname(fileURLToPath(import.meta.url));
    const html = readFileSync(join(here, "..", "dds_web.html"), "utf8");
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");

    // Assert
    const neMatch = html.match(
        /<div class="[^"]*grid-filler-ne[^"]*"[^>]*>([\s\S]*?)<\/div>/
    );
    assert.ok(neMatch, "northeast filler cell present");
    assert.match(neMatch[1], /id="contract-status"/);
    assert.doesNotMatch(neMatch[0], /aria-hidden="true"/);
    assert.match(css, /\.grid-item\.grid-filler-ne\s*\{[^}]*font-size:/s);
    assert.match(css, /\.contract-status-denom/);
    assert.match(css, /\.contract-status-by/);
    assert.match(css, /\.contract-status-declarer/);
    // Declarer matches denomination size; "by" sits between them on one row.
    assert.match(
        css,
        /\.contract-status-denom\s*\{[^}]*font-size:\s*1\.6em/s
    );
    assert.match(
        css,
        /\.contract-status-declarer\s*\{[^}]*font-size:\s*1\.6em/s
    );
    assert.match(
        css,
        /\.contract-status-panel\s*\{[^}]*display:\s*flex/s
    );
    assert.doesNotMatch(
        css,
        /\.contract-status-panel\s*\{[^}]*flex-direction:\s*column/s
    );
    assert.doesNotMatch(css, /\.contract-status-declarer\s*\{[^}]*margin-top:/s);
});

test("hand diagram markup uses hand-suit rows with concealed text inputs", () => {
    // Arrange
    const here = dirname(fileURLToPath(import.meta.url));
    const htmlPath = join(here, "..", "dds_web.html");
    const cssPath = join(here, "..", "dds_web.css");

    // Act
    const html = readFileSync(htmlPath, "utf8");
    const css = readFileSync(cssPath, "utf8");

    // Assert: outer hit-target wraps inner content (glyph + holding + input).
    assert.match(
        html,
        /<span class="hand-suit">\s*<span class="hand-suit-content">\s*<spade-suit>[\s\S]*?id="north_spades_cards"[\s\S]*?id="north_spades"[^>]*class="[^"]*hand-suit-input/
    );
    assert.equal((html.match(/class="hand-suit"/g) ?? []).length, 16);
    assert.equal((html.match(/class="hand-suit-content"/g) ?? []).length, 16);
    assert.equal((html.match(/class="hand-suit-input"/g) ?? []).length, 16);
    // Concealed inputs still need accessible names for keyboard/AT users.
    assert.match(
        html,
        /id="north_spades"[^>]*aria-label="North spades"/
    );
    assert.match(
        html,
        /id="west_clubs"[^>]*aria-label="West clubs"/
    );
    assert.equal((html.match(/class="hand-suit-input"[^>]*aria-label="/g) ?? []).length, 16);
    assert.match(css, /\.hand-suit-input\s*\{[^}]*color:\s*transparent/s);
    assert.match(css, /\.hand-suit-input\s*\{[^}]*caret-color:/s);
});

test("hand seats left-align suit symbols in the diagram", () => {
    // Arrange
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");

    // Assert: beat .grid-item { text-align: center } via higher specificity
    // and source order so filled holdings stay left-aligned, not centered.
    const gridItemAlign = css.search(/\.grid-item\s*\{[^}]*text-align:\s*center/s);
    const handAlign = css.search(
        /\.grid-item\.hand-north,\s*\n\s*\.grid-item\.hand-east,\s*\n\s*\.grid-item\.hand-south,\s*\n\s*\.grid-item\.hand-west\s*\{[^}]*text-align:\s*left/s
    );

    assert.ok(gridItemAlign >= 0, "grid-item centers by default");
    assert.ok(handAlign >= 0, "hand seats declare left alignment");
    assert.ok(
        handAlign > gridItemAlign,
        "hand left-align must follow .grid-item so it wins the cascade"
    );
    // All seats need room for typical 8-card suits (e.g. Everyone makes 3N).
    // Equal fractional columns; min-width:0 stops longer holdings from
    // expanding a column (layout jump).
    assert.match(
        css,
        /\.grid-container\s*\{[^}]*grid-template-columns:\s*1\.5fr\s+1\.5fr\s+1\.5fr/s
    );
    assert.match(css, /\.grid-item\s*\{[^}]*min-width:\s*0/s);
    assert.match(css, /\.grid-outer\s*\{[^}]*max-width:\s*1100px/s);
});

test("suit rows pin glyphs so card columns left-align vertically", () => {
    // Arrange
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");

    // Assert: fixed-width suit glyph column for hands and center undeployed.
    // Content sizing lives on .hand-suit-content; .hand-suit is the hit target.
    assert.match(css, /\.hand-suit-content\s*\{[^}]*display:\s*inline-flex/s);
    assert.match(css, /\.deck-suit-row\s*\{[^}]*display:\s*flex/s);
    // Tight glyph-to-card gap shared by hands and center.
    assert.match(
        css,
        /\.hand-suit-content,\s*\n\s*\.deck-suit-row\s*\{[^}]*gap:\s*0(?:em|px)?/s
    );
    assert.match(
        css,
        /\.hand-suit-content\s*>\s*:is\(spade-suit,\s*heart-suit,\s*diamond-suit,\s*club-suit\)\s*,\s*\n\s*\.deck-suit-row\s*>\s*:is\(spade-suit,\s*heart-suit,\s*diamond-suit,\s*club-suit\)\s*\{[^}]*flex:\s*0\s+0\s+1em/s
    );
});

test("suit rows stretch full width so empty space right of the glyph is clickable", () => {
    // Outer .hand-suit is the navigation/hit target; inner content caps at the
    // seat width so long holdings can flex-shrink instead of overflowing.
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    const hit = css.match(/\.hand-suit\s*\{([^}]*)\}/s);
    const content = css.match(/\.hand-suit-content\s*\{([^}]*)\}/s);

    assert.ok(hit, ".hand-suit rule present");
    assert.match(hit[1], /width:\s*100%/);
    assert.match(hit[1], /cursor:\s*text/);
    assert.doesNotMatch(hit[1], /display:\s*inline-flex/);
    assert.ok(content, ".hand-suit-content rule present");
    assert.match(content[1], /display:\s*inline-flex/);
    assert.match(content[1], /max-width:\s*100%/);
    assert.doesNotMatch(content[1], /(?:^|[^-])width:\s*100%/);
});

test("hand card-count note indents to the suit pip column", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    const count = css.match(/\.hand-card-count\s*\{([^}]*)\}/s);

    assert.ok(count, ".hand-card-count rule present");
    // Indent one glyph column in em so it tracks the diagram base size.
    assert.match(count[1], /padding-left:\s*1em/);
});

test("diagram frame uses a rem base font inherited by seats and result chrome", () => {
    // rem + container query (not px) so tablets / narrow windows / user font
    // scaling are not locked to one device, without a JS font fitter.
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    const frame = css.match(/\.grid-container\s*\{([^}]*)\}/s);

    assert.ok(frame, ".grid-container rule present");
    assert.match(frame[1], /container-type:\s*inline-size/);
    assert.match(
        frame[1],
        /font-size:\s*clamp\(\s*0\.5rem\s*,\s*4cqi\s*,\s*1\.875rem\s*\)/
    );
    assert.doesNotMatch(frame[1], /font-size:\s*\d+px/);
    assert.doesNotMatch(frame[1], /font-size:\s*1\.875rem\s*;/);
    assert.match(css, /\.grid-item\s*\{[^}]*font-size:\s*1em/s);
    assert.match(
        css,
        /\.grid-item\.grid-filler-se\s*\{[^}]*font-size:\s*1em/s
    );
    assert.match(
        css,
        /\.diagram-status-text\s*\{[^}]*font-size:\s*0\.5em/s
    );
});

test("Click a cell hint and Solved in text share one scalable status font", () => {
    // Both live in the SE cell and track the rem diagram base via em.
    // Fixed 0.5em usually fits one line; wrapping is allowed so partial-deal
    // hints and longer #result errors do not overflow a narrow SE cell.
    const here = dirname(fileURLToPath(import.meta.url));
    const html = readFileSync(join(here, "..", "dds_web.html"), "utf8");
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    const shared = css.match(/\.diagram-status-text\s*\{([^}]*)\}/s);

    assert.match(
        html,
        /id="result-table-hint"[^>]*class="[^"]*\bdiagram-status-text\b/
    );
    assert.match(
        html,
        /id="result"[^>]*class="[^"]*\bdiagram-status-text\b/
    );
    assert.ok(shared, ".diagram-status-text rule present");
    assert.match(shared[1], /font-size:\s*0\.5em/);
    assert.match(shared[1], /line-height:\s*1\.2/);
    assert.doesNotMatch(shared[1], /white-space:\s*nowrap/);
    assert.doesNotMatch(css, /#result[^{]*\{[^}]*font-size:/s);
    assert.doesNotMatch(css, /\.result-table-hint[^{]*\{[^}]*font-size:/s);
    assert.doesNotMatch(css, /#result[^{]*\{[^}]*0\.9rem/s);
});

test("long suit holdings flex-shrink inside the seat instead of overflowing", () => {
    // CSS packs cards into the reserved seat width; no JS font fitting.
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    const content = css.match(/\.hand-suit-content\s*\{([^}]*)\}/s);
    const holding = css.match(/\.hand-holding\s*\{([^}]*)\}/s);
    const card = css.match(/\.hand-card\s*\{([^}]*)\}/s);
    const deck = css.match(/\.deck-suit-row\s*\{([^}]*)\}/s);

    assert.ok(content, ".hand-suit-content rule present");
    assert.match(content[1], /max-width:\s*100%/);
    assert.ok(holding, ".hand-holding rule present");
    assert.match(holding[1], /display:\s*inline-flex/);
    assert.match(holding[1], /min-width:\s*0/);
    assert.match(holding[1], /flex:\s*1\s+1\s+auto/);
    assert.ok(card, ".hand-card rule present");
    assert.match(card[1], /flex:\s*1\s+1\s+auto/);
    assert.match(card[1], /min-width:\s*0\.35em/);
    assert.match(card[1], /box-sizing:\s*border-box/);
    assert.match(card[1], /overflow:\s*hidden/);
    // Borders/padding in em so chrome shrinks with the container-query font.
    assert.match(card[1], /border:\s*[\d.]+em\s+solid/);
    assert.doesNotMatch(card[1], /border:\s*\d+px\s+solid/);
    assert.ok(deck, ".deck-suit-row rule present");
    assert.match(deck[1], /max-width:\s*100%/);
    const undeployed = css.match(/#deck-status\s*\{([^}]*)\}/s);
    assert.ok(undeployed, "#deck-status rule present");
    assert.match(undeployed[1], /max-width:\s*100%/);
    assert.match(undeployed[1], /min-width:\s*0/);
});

test("center undeployed pips share dealt hand-card spacing", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    const dealt = css.match(/\.hand-card\s*\{([^}]*)\}/s);

    assert.ok(dealt, ".hand-card rule present");
    assert.match(dealt[1], /margin:\s*0\s+0\.01em\s+0\s+0/);
    assert.match(dealt[1], /padding:\s*0\s+0\.04em\s+0\.18em\s+0\.02em/);
    // No center-only spacing override — undeployed cards match dealt pips.
    assert.doesNotMatch(css, /#deck-status\s+\.hand-card\s*\{[^}]*margin/s);
    assert.doesNotMatch(css, /#deck-status\s+\.hand-card\s*\{[^}]*padding/s);
});

test("diagram layout does not use a JS font fitter", () => {
    // Long holdings pack via CSS flex-shrink; keep hit/content nesting only.
    const document = createMockDocument();
    const resizeListeners = [];
    const ctx = loadDdsWeb(document, {
        window: {
            addEventListener(type, listener) {
                resizeListeners.push({ type, listener });
            },
        },
    });

    ctx.pageLoad();

    assert.equal(typeof ctx.fitDiagramFonts, "undefined");
    assert.equal(typeof ctx.fitHandCards, "undefined");
    assert.equal(typeof ctx.fitCenterDeckCards, "undefined");
    assert.equal(typeof ctx.fitSouthHandCards, "undefined");
    assert.equal(typeof ctx.fitEastHandCards, "undefined");
    assert.ok(
        !resizeListeners.some((entry) => entry.type === "resize"),
        "pageLoad must not wire a resize font-fit listener"
    );
});

test("updateDeckStatus still rewrites the undeployed strip without fitting", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const emptyHands = {
        north: [],
        east: [],
        south: [],
        west: [],
    };

    ctx.updateDeckStatus(emptyHands);

    const deck = document.getElementById("deck-status");
    assert.match(deck.innerHTML, /deck-suit-row/);
    assert.ok(!deck.style.fontSize, "no inline fit font on the deck");
});

test("updateHandCardDisplays still rewrites holdings without fitting", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);

    ctx.updateHandCardDisplays({
        north: [],
        east: [],
        south: cardsFromKeys(ctx, [
            "SA", "SK", "SQ", "SJ", "ST", "S9", "S8", "S7", "S6", "S5", "S4", "S3", "S2",
        ]),
        west: [],
    });

    assert.match(
        document.getElementById("south_spades_cards").innerHTML,
        /data-card="SA"/
    );
});

test("hand-card pips show a light outline affordance for clickability", () => {
    // Arrange
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    const handCardMatch = css.match(/\.hand-card\s*\{([^}]*)\}/s);

    // Assert: resting state (not only :hover) has a visible clickable cue.
    assert.ok(handCardMatch, ".hand-card rule present");
    const rules = handCardMatch[1];
    assert.doesNotMatch(rules, /border:\s*none/);
    assert.match(
        rules,
        /(?:outline:\s*[\d.]+(?:px|em)\s+solid|border:\s*[\d.]+(?:px|em)\s+solid|box-shadow:\s*0\s+0\s+0\s+[\d.]+(?:px|em))/
    );
});

test("typing a pip into a suit input inserts the matching hand-card glyph", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.pageLoad();

    // Act: type as the user would — set value then fire input.
    document.setValue("north_spades", "A");
    document.element("north_spades").dispatch("input", {});

    // Assert
    assert.equal(document.element("north_spades").value, "A");
    assert.match(
        document.element("north_spades_cards").innerHTML,
        /class="hand-card"[^>]*data-card="SA"[^>]*>A<\/button>/
    );
});

test("handleHandSuitClick does not steal focus from a hand-card click", () => {
    // Arrange
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    document.setActiveElement("east_hearts");
    let focused = false;
    const input = document.element("north_spades");
    input.focus = () => {
        focused = true;
    };
    const target = {
        closest(selector) {
            if (selector === ".hand-card") {
                return { className: "hand-card" };
            }
            if (selector === ".hand-suit") {
                return {
                    querySelector() {
                        return input;
                    },
                };
            }
            return null;
        },
    };

    // Act
    ctx.handleHandSuitClick({ target });

    // Assert
    assert.equal(focused, false);
});

const GRAND_SLAM_PBN =
    "N:AKQJ.AKQJ.T98.T9 5432.5432.32.432 T98.T9.AKQJ.AKQJ 76.876.7654.8765";
const EVERYONE_3N_PBN =
    'N:QT9.A8765432.KJ. KJ..A8765432.QT9 A8765432.QT9..KJ .KJ.QT9.A8765432';
const LIST1_PBN =
    "N:Q87.T8.AKJT64.J6 964.AJ765.Q73.74 AKJT2.Q943..AK95 53.K2.9852.QT832";
const DLM_BOARD_01 =
    "Board 01=fnbkmmincldklcfcofoiefnapm018";
const LIN_DEAL =
    "pn|a,b,c,d|st||md|3S27AH3489TD5JC45J,S358QKH56D4KAC3QK,S4JH2JQD2678TC678,|rh||ah|Board 1|sv|o|";

test("runDdsWebScripts exposes parseFirstDealFromText", () => {
    // Arrange / Act: same classic-script order as the deployed page.
    const sandbox = {
        document: createMockDocument(),
        console,
        Promise,
        Error,
        setTimeout,
        clearTimeout,
    };
    const ctx = createContext(sandbox);
    runDdsWebScripts(ctx);
    const deal = ctx.parseFirstDealFromText(`[Deal "${EVERYONE_3N_PBN}"]`);

    // Assert: deal-import API is available after the full load sequence.
    assert.equal(deal.north, "QT9.A8765432.KJ.");
    assert.equal(deal.east, "KJ..A8765432.QT9");
    assert.equal(deal.south, "A8765432.QT9..KJ");
    assert.equal(deal.west, ".KJ.QT9.A8765432");
});

test("runDdsWebScripts exposes Card and handsToPbn", () => {
    // Arrange / Act: same classic-script order as the deployed page.
    const sandbox = {
        document: createMockDocument(),
        console,
        Promise,
        Error,
        setTimeout,
        clearTimeout,
    };
    const ctx = createContext(sandbox);
    runDdsWebScripts(ctx);
    const card = new ctx.Card("hearts", "K");
    const pbn = ctx.handsToPbn({
        north: cardsFromKeys(ctx, ["SA", "SK", "SQ", "SJ", "ST", "S9", "S8", "S7", "S6", "S5", "S4", "S3", "S2"]),
        east: cardsFromKeys(ctx, ["HA", "HK", "HQ", "HJ", "HT", "H9", "H8", "H7", "H6", "H5", "H4", "H3", "H2"]),
        south: cardsFromKeys(ctx, ["DA", "DK", "DQ", "DJ", "DT", "D9", "D8", "D7", "D6", "D5", "D4", "D3", "D2"]),
        west: cardsFromKeys(ctx, ["CA", "CK", "CQ", "CJ", "CT", "C9", "C8", "C7", "C6", "C5", "C4", "C3", "C2"]),
    });

    // Assert: deal-model API is available after the full load sequence.
    assert.equal(card.key(), "HK");
    assert.equal(
        pbn,
        "N:AKQJT98765432... .AKQJT98765432.. ..AKQJT98765432. ...AKQJT98765432"
    );
    assert.equal(ctx.openingLeader("south"), "west");
    assert.equal(ctx.pipFromDdsRank(14), "A");
});

function assertImportedDeal(ctx, document, expected) {
    assert.equal(document.element("north_spades").value, expected.north[0]);
    assert.equal(document.element("north_hearts").value, expected.north[1]);
    assert.equal(document.element("north_diamonds").value, expected.north[2]);
    assert.equal(document.element("north_clubs").value, expected.north[3]);
    assert.equal(document.element("east_spades").value, expected.east[0]);
    assert.equal(document.element("east_hearts").value, expected.east[1]);
    assert.equal(document.element("east_diamonds").value, expected.east[2]);
    assert.equal(document.element("east_clubs").value, expected.east[3]);
    assert.equal(document.element("south_spades").value, expected.south[0]);
    assert.equal(document.element("south_hearts").value, expected.south[1]);
    assert.equal(document.element("south_diamonds").value, expected.south[2]);
    assert.equal(document.element("south_clubs").value, expected.south[3]);
    assert.equal(document.element("west_spades").value, expected.west[0]);
    assert.equal(document.element("west_hearts").value, expected.west[1]);
    assert.equal(document.element("west_diamonds").value, expected.west[2]);
    assert.equal(document.element("west_clubs").value, expected.west[3]);
    assert.equal(ctx.inputIsValid(ctx.collectHands()), "");
}

test("parseFirstDealFromText reads a PBN Deal tag", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const deal = ctx.parseFirstDealFromText(`[Deal "${EVERYONE_3N_PBN}"]`);
    assert.equal(deal.north, "QT9.A8765432.KJ.");
    assert.equal(deal.east, "KJ..A8765432.QT9");
    assert.equal(deal.south, "A8765432.QT9..KJ");
    assert.equal(deal.west, ".KJ.QT9.A8765432");
});

test("parseFirstDealFromText accepts equal short PBN hands", () => {
    // Arrange / Act: one card each (partial deal the solver already accepts).
    const ctx = loadDdsWeb(createMockDocument());
    const deal = ctx.parseFirstDealFromText(
        '[Deal "N:A... .K.. ..Q. ...J"]'
    );

    // Assert
    assert.equal(deal.north, "A...");
    assert.equal(deal.east, ".K..");
    assert.equal(deal.south, "..Q.");
    assert.equal(deal.west, "...J");
});

test("parseFirstDealFromText accepts a multi-card partial PBN deal", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const deal = ctx.parseFirstDealFromText(
        '[Deal "N:AK.Q.. .JT.9. ..87.6 ...543"]'
    );

    assert.equal(deal.north, "AK.Q..");
    assert.equal(deal.east, ".JT.9.");
    assert.equal(deal.south, "..87.6");
    assert.equal(deal.west, "...543");
});

test("parseFirstDealFromText rejects unequal-length PBN hands", () => {
    const ctx = loadDdsWeb(createMockDocument());

    assert.throws(
        () => ctx.parseFirstDealFromText('[Deal "N:A... .K.. ..Q. ..."]'),
        /equal|length|card/i
    );
});

test("importDealFromText loads a partial PBN deal into the diagram", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);

    const err = ctx.importDealFromText('[Deal "N:A... .K.. ..Q. ...J"]');

    assert.equal(err, "");
    assertImportedDeal(ctx, document, {
        north: ["A", "", "", ""],
        east: ["", "K", "", ""],
        south: ["", "", "Q", ""],
        west: ["", "", "", "J"],
    });
});

test("parseFirstDealFromText accepts equal short LIN hands", () => {
    // Arrange / Act: four one-card hands in fixed S,W,N,E order.
    const ctx = loadDdsWeb(createMockDocument());
    const deal = ctx.parseFirstDealFromText("md|3SA,HK,DQ,CJ|");

    // Assert
    assert.equal(deal.south, "A...");
    assert.equal(deal.west, ".K..");
    assert.equal(deal.north, "..Q.");
    assert.equal(deal.east, "...J");
});

test("parseFirstDealFromText accepts equal short sol-style hands", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const deal = ctx.parseFirstDealFromText("A... .K.. ..Q. ...J\n");

    assert.equal(deal.north, "A...");
    assert.equal(deal.east, ".K..");
    assert.equal(deal.south, "..Q.");
    assert.equal(deal.west, "...J");
});

test("parseFirstDealFromText rejects omitted-hand LIN for partial deals", () => {
    // Full-deck fourth-hand completion cannot infer a short equal fourth hand.
    const ctx = loadDdsWeb(createMockDocument());

    assert.throws(
        () => ctx.parseFirstDealFromText("md|3SA,HK,DQ,|"),
        /omitted hand|13-card|full/i
    );
});

test("parseFirstDealFromText uses the first PBN deal when several are present", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        `[Deal "${LIST1_PBN}"]`,
        `[Deal "${EVERYONE_3N_PBN}"]`,
    ].join("\n");
    const deal = ctx.parseFirstDealFromText(text);
    assert.equal(deal.north, "Q87.T8.AKJT64.J6");
    assert.equal(deal.west, "53.K2.9852.QT832");
});

test("parseAllDealsFromText returns every PBN Deal tag in order", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        `[Board "1"]`,
        `[Deal "${LIST1_PBN}"]`,
        `[Board "2"]`,
        `[Deal "${EVERYONE_3N_PBN}"]`,
    ].join("\n");
    const deals = ctx.parseAllDealsFromText(text);
    assert.equal(deals.length, 2);
    assert.equal(deals[0].boardNumber, "1");
    assert.equal(deals[0].deal.north, "Q87.T8.AKJT64.J6");
    assert.equal(deals[1].boardNumber, "2");
    assert.equal(deals[1].deal.north, "QT9.A8765432.KJ.");
});

test("parseAllDealsFromText numbers untitled PBN deals from 1", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        `[Deal "${LIST1_PBN}"]`,
        `[Deal "${EVERYONE_3N_PBN}"]`,
    ].join("\n");
    const deals = ctx.parseAllDealsFromText(text);
    assert.equal(deals.length, 2);
    assert.equal(deals[0].boardNumber, "1");
    assert.equal(deals[1].boardNumber, "2");
    // Navigation indices are not real board numbers for dealer/vul inference.
    assert.equal(deals[0].boardNumberKnown, false);
    assert.equal(deals[1].boardNumberKnown, false);
});

test("parseAllDealsFromText preserves Dealer and Vulnerable tags", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        `[Board "7"]`,
        `[Dealer "W"]`,
        `[Vulnerable "None"]`,
        `[Deal "${LIST1_PBN}"]`,
    ].join("\n");
    const deals = ctx.parseAllDealsFromText(text);
    assert.equal(deals.length, 1);
    assert.equal(deals[0].boardNumber, "7");
    assert.equal(deals[0].boardNumberKnown, true);
    assert.equal(deals[0].dealer, "W");
    assert.equal(deals[0].vulnerability, "None");
});

test("parseAllDealsFromText ignores Board and Dealer tags inside PBN comments", () => {
    // Commented-out metadata must not surface as dealer/vul or a known board.
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        `; [Board "7"]`,
        `; [Dealer "W"]`,
        `{ [Vulnerable "None"] }`,
        `[Deal "${LIST1_PBN}"]`,
    ].join("\n");
    const deals = ctx.parseAllDealsFromText(text);
    assert.equal(deals.length, 1);
    assert.equal(deals[0].boardNumberKnown, false);
    assert.equal(deals[0].dealer, null);
    assert.equal(deals[0].vulnerability, null);
});

test("parseAllDealsFromText keeps real tags when braces appear inside semicolon comments", () => {
    // Stripping {…} before ;-comments would let "; { note" span to a later
    // "; } end" and swallow the real Dealer/Vulnerable lines between them.
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        `[Board "7"]`,
        `; { note`,
        `[Dealer "W"]`,
        `[Vulnerable "None"]`,
        `; } end note`,
        `[Deal "${LIST1_PBN}"]`,
    ].join("\n");
    const deals = ctx.parseAllDealsFromText(text);
    assert.equal(deals.length, 1);
    assert.equal(deals[0].boardNumber, "7");
    assert.equal(deals[0].boardNumberKnown, true);
    assert.equal(deals[0].dealer, "W");
    assert.equal(deals[0].vulnerability, "None");
});

test("parseAllDealsFromText does not let commented tags after one Deal affect the next", () => {
    // Record splitting takes tags between Deal N and Deal N+1 as the next
    // record's preceding text; commented Dealer/Vulnerable there must not
    // attach to the following board.
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        `[Board "1"]`,
        `[Dealer "N"]`,
        `[Vulnerable "None"]`,
        `[Deal "${LIST1_PBN}"]`,
        `; [Dealer "W"]`,
        `; [Vulnerable "Both"]`,
        `[Board "2"]`,
        `[Deal "${EVERYONE_3N_PBN}"]`,
    ].join("\n");
    const deals = ctx.parseAllDealsFromText(text);
    assert.equal(deals.length, 2);
    assert.equal(deals[0].dealer, "N");
    assert.equal(deals[0].vulnerability, "None");
    assert.equal(deals[1].boardNumber, "2");
    assert.equal(deals[1].boardNumberKnown, true);
    assert.equal(deals[1].dealer, null);
    assert.equal(deals[1].vulnerability, null);
});

test("parseAllDealsFromText keeps real tags when escaped quotes precede a brace", () => {
    // An escaped quote must not end the quoted value; otherwise `{` in
    // The "{Final" starts a curly comment that swallows Dealer/Vulnerable.
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        `[Event "The \\"{Final\\""]`,
        `[Board "7"]`,
        `[Dealer "W"]`,
        `[Vulnerable "None"]`,
        `[Deal "${LIST1_PBN}"]`,
    ].join("\n");
    const deals = ctx.parseAllDealsFromText(text);
    assert.equal(deals.length, 1);
    assert.equal(deals[0].boardNumber, "7");
    assert.equal(deals[0].boardNumberKnown, true);
    assert.equal(deals[0].dealer, "W");
    assert.equal(deals[0].vulnerability, "None");
});

test("parseAllDealsFromText does not reuse a prior Board tag for an untitled deal", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        `[Board "3"]`,
        `[Deal "${LIST1_PBN}"]`,
        `[Deal "${EVERYONE_3N_PBN}"]`,
    ].join("\n");
    const deals = ctx.parseAllDealsFromText(text);
    assert.equal(deals.length, 2);
    assert.equal(deals[0].boardNumber, "3");
    assert.equal(deals[1].boardNumber, "2");
});

test("parseAllDealsFromText keeps only the first copy of identical PBN deals", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        `[Board "1"]`,
        `[Deal "${LIST1_PBN}"]`,
        `[Board "2"]`,
        `[Deal "${LIST1_PBN}"]`,
        `[Board "3"]`,
        `[Deal "${EVERYONE_3N_PBN}"]`,
        `[Board "4"]`,
        `[Deal "${LIST1_PBN}"]`,
    ].join("\n");
    const deals = ctx.parseAllDealsFromText(text);
    assert.equal(deals.length, 2);
    assert.equal(deals[0].boardNumber, "1");
    assert.equal(deals[0].deal.north, "Q87.T8.AKJT64.J6");
    assert.equal(deals[1].boardNumber, "3");
    assert.equal(deals[1].deal.north, "QT9.A8765432.KJ.");
});

test("importDealFromText treats a PBN of only duplicate deals as a single deal", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    const text = [
        `[Board "1"]`,
        `[Deal "${LIST1_PBN}"]`,
        `[Board "2"]`,
        `[Deal "${LIST1_PBN}"]`,
    ].join("\n");
    const err = ctx.importDealFromText(text);
    assert.equal(err, "");
    assert.equal(document.element("north_spades").value, "Q87");
    assert.equal(document.element("hand-record").hidden, true);
    assert.equal(document.element("hand-record-nav").hidden, true);
});

test("importDealFromText loads multiple PBN deals into board navigation", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    const text = [
        `[Board "3"]`,
        `[Deal "${LIST1_PBN}"]`,
        `[Board "4"]`,
        `[Deal "${EVERYONE_3N_PBN}"]`,
    ].join("\n");
    const err = ctx.importDealFromText(text);
    assert.equal(err, "");
    assert.equal(document.element("north_spades").value, "Q87");
    assert.equal(document.element("hand-record").hidden, false);
    assert.equal(document.element("hand-record-nav").hidden, false);
    assert.equal(
        document.element("hand-record-label").textContent,
        "Board 3 of 2"
    );
    ctx.handRecordNext();
    assert.equal(document.element("north_spades").value, "QT9");
    assert.equal(
        document.element("hand-record-label").textContent,
        "Board 4 of 2"
    );
});

test("parseFirstDealFromText reads a dtest .txt PBN line", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const text =
        "NUMBER 1 \n" +
        `PBN 1 0 2 0 "${LIST1_PBN}" \n` +
        "TABLE 11 2 11 1\n";
    const deal = ctx.parseFirstDealFromText(text);
    assert.equal(deal.north, "Q87.T8.AKJT64.J6");
    assert.equal(deal.east, "964.AJ765.Q73.74");
    assert.equal(deal.south, "AKJT2.Q943..AK95");
    assert.equal(deal.west, "53.K2.9852.QT832");
});

test("parseFirstDealFromText reads a LIN md| deal and fills the omitted hand", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const deal = ctx.parseFirstDealFromText(LIN_DEAL);
    assert.equal(deal.south, "A72.T9843.J5.J54");
    assert.equal(deal.west, "KQ853.65.AK4.KQ3");
    assert.equal(deal.north, "J4.QJ2.T8762.876");
    assert.equal(deal.east, "T96.AK7.Q93.AT92");
});

test("parseFirstDealFromText keeps LIN hands in S,W,N,E order for every dealer digit", () => {
    // BBO md| hands are always South, West, North, East; the leading digit is
    // only the dealer (1=S … 4=E), not a rotation of the hand list.
    const ctx = loadDdsWeb(createMockDocument());
    const hands =
        "SQ953HJ84D6CQ9843,S64HA96DT2CAKJ652,ST82HT5DAKJ743CT7,";
    for (const dealer of ["1", "2", "3", "4"]) {
        const deal = ctx.parseFirstDealFromText("md|" + dealer + hands);
        assert.equal(deal.south, "Q953.J84.6.Q9843", "dealer " + dealer);
        assert.equal(deal.west, "64.A96.T2.AKJ652", "dealer " + dealer);
        assert.equal(deal.north, "T82.T5.AKJ743.T7", "dealer " + dealer);
    }
});

test("parseFirstDealFromText uses the first LIN deal when several are present", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const second =
        "md|3S6HKQ65432DAT32C6,SK952H87D965CAJT8,SAQJ73HAJ9DK84C32,|";
    const deal = ctx.parseFirstDealFromText(LIN_DEAL + "\n" + second);
    assert.equal(deal.north, "J4.QJ2.T8762.876");
});

test("parseFirstDealFromText reads the first DLM board", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        "[DOCUMENT]",
        "From board=1",
        "To board=2",
        DLM_BOARD_01,
        "Board 02=aaaaaaaeeeeeeeiiiiiiimmmmmmm000",
    ].join("\r\n");
    const deal = ctx.parseFirstDealFromText(text);
    assert.equal(deal.north, "T53.AJ7.AT.AQ762");
    assert.equal(deal.east, "AKJ9.Q.QJ65.KJT8");
    assert.equal(deal.south, "872.T9543.K9732.");
    assert.equal(deal.west, "Q64.K862.84.9543");
});

test("importDealFromText loads a PBN deal into the diagram", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const err = ctx.importDealFromText(`[Deal "${GRAND_SLAM_PBN}"]`);
    assert.equal(err, "");
    assertImportedDeal(ctx, document, {
        north: ["AKQJ", "AKQJ", "T98", "T9"],
        east: ["5432", "5432", "32", "432"],
        south: ["T98", "T9", "AKQJ", "AKQJ"],
        west: ["76", "876", "7654", "8765"],
    });
});

test("parseFirstDealFromText reads a sol-style .txt line without a seat letter", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const text =
        "T5.K4.652.A98542 K6.QJT976.QT7.Q6 432.A.AKJ93.JT73 AQJ987.8532.84.K:65658888888843433232\n" +
        "T98.AKQT4.K853.8 Q6532.8.AJ2.9753 AK.76532.96.QJ62 J74.J9.QT74.AKT4:66769999333376769999\n";
    const deal = ctx.parseFirstDealFromText(text);
    assert.equal(deal.north, "T5.K4.652.A98542");
    assert.equal(deal.east, "K6.QJT976.QT7.Q6");
    assert.equal(deal.south, "432.A.AKJ93.JT73");
    assert.equal(deal.west, "AQJ987.8532.84.K");
});

test("importDealFromText loads the first sol-style deal into the diagram", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const err = ctx.importDealFromText(
        "T5.K4.652.A98542 K6.QJT976.QT7.Q6 432.A.AKJ93.JT73 AQJ987.8532.84.K:65658888888843433232\n"
    );
    assert.equal(err, "");
    assertImportedDeal(ctx, document, {
        north: ["T5", "K4", "652", "A98542"],
        east: ["K6", "QJT976", "QT7", "Q6"],
        south: ["432", "A", "AKJ93", "JT73"],
        west: ["AQJ987", "8532", "84", "K"],
    });
});

test("importDealFromText reports when no deal is found", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const err = ctx.importDealFromText("not a bridge deal file");
    assert.match(err, /deal/i);
    assert.match(err, /sol/i);
});

test("importDealFromText rejects a duplicated card without changing the diagram", () => {
    // Arrange: SA appears in both North and East (S5 missing).
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    document.setValue("north_spades", "T");

    // Act
    const err = ctx.importDealFromText(
        '[Deal "N:AKQJ.AKQJ.T98.T9 A432.5432.32.432 T98.T9.AKQJ.AKQJ 76.876.7654.8765"]'
    );

    // Assert
    assert.notEqual(err, "");
    assert.match(err, /deal|card|duplicate/i);
    assert.equal(document.element("north_spades").value, "T");
});

test("handleDealFileSelected imports through the file input path", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const input = {
        files: [
            {
                text: async () =>
                    '[Deal "N:AKQJ.AKQJ.T98.T9 5432.5432.32.432 T98.T9.AKQJ.AKQJ 76.876.7654.8765"]',
            },
        ],
    };

    await ctx.handleDealFileSelected(input);

    assert.equal(document.element("north_spades").value, "AKQJ");
    assert.equal(document.element("west_clubs").value, "8765");
    // A trailing solve may paint Computing…; import itself must not leave an error.
    assert.doesNotMatch(
        document.element("result").innerHTML,
        /PBN|LIN|DLM|sol-style|Could not|duplicated/i
    );
});

test("handleDealFileSelected reports an import error through the file input path", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.setDealSolveDebounceMs(500);
    const input = {
        files: [
            {
                text: async () => "not a bridge deal file",
            },
        ],
    };

    await ctx.handleDealFileSelected(input);

    assert.match(document.element("result").innerHTML, /PBN|LIN|DLM|sol-style/i);
});

test("handleDealFileSelected ignores a superseded slower file read", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    let releaseSlow;
    const slowText = new Promise((resolve) => {
        releaseSlow = resolve;
    });
    const slowFile = {
        text: async () => slowText,
    };
    const fastFile = {
        text: async () =>
            '[Deal "N:AKQJ.AKQJ.T98.T9 5432.5432.32.432 T98.T9.AKQJ.AKQJ 76.876.7654.8765"]',
    };
    const input = { files: [slowFile] };

    const first = ctx.handleDealFileSelected(input);
    input.files = [fastFile];
    await ctx.handleDealFileSelected(input);
    releaseSlow(`[Deal "${PART_SCORE_PBN}"]`);
    await first;

    assert.equal(document.element("north_spades").value, "AKQJ");
});

test("handleDealFileSelected ignores a superseded slower PDF import", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    let releaseSlow;
    const slowBytes = new Promise((resolve) => {
        releaseSlow = resolve;
    });
    const slowPdfHands = {
        north: { spades: "AKQJ", hearts: "AKQJ", diamonds: "T98", clubs: "T9" },
        east: { spades: "5432", hearts: "5432", diamonds: "32", clubs: "432" },
        south: { spades: "T98", hearts: "T9", diamonds: "AKQJ", clubs: "AKQJ" },
        west: { spades: "76", hearts: "876", diamonds: "7654", clubs: "8765" },
    };
    ctx.loadAllBoardsFromHandRecordPdf = async (bytes) => {
        if (bytes && bytes.byteLength === 1) {
            await slowBytes;
            return [{ boardNumber: "99", hands: slowPdfHands }];
        }
        return [
            {
                boardNumber: "1",
                hands: {
                    north: {
                        spades: "AJ7",
                        hearts: "QT3",
                        diamonds: "T7",
                        clubs: "QJT86",
                    },
                    east: {
                        spades: "82",
                        hearts: "9764",
                        diamonds: "K85",
                        clubs: "A742",
                    },
                    south: {
                        spades: "KQ64",
                        hearts: "K",
                        diamonds: "QJ642",
                        clubs: "K95",
                    },
                    west: {
                        spades: "T953",
                        hearts: "AJ852",
                        diamonds: "A93",
                        clubs: "3",
                    },
                },
            },
        ];
    };
    const slowFile = {
        name: "slow.pdf",
        type: "application/pdf",
        arrayBuffer: async () => new Uint8Array([1]).buffer,
    };
    const fastFile = {
        name: "fast.pdf",
        type: "application/pdf",
        arrayBuffer: async () => new Uint8Array([2, 3]).buffer,
    };
    const input = { files: [slowFile] };

    const first = ctx.handleDealFileSelected(input);
    input.files = [fastFile];
    await ctx.handleDealFileSelected(input);
    releaseSlow();
    await first;

    assert.equal(document.element("north_spades").value, "AJ7");
    assert.equal(ctx.handRecordBoards.length, 1);
    assert.equal(ctx.handRecordBoards[0].boardNumber, "1");
});

test("superseded PDF import does not clear a newer import's progress", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    let releaseSlowParse;
    const slowPdfHands = {
        north: { spades: "AKQJ", hearts: "AKQJ", diamonds: "T98", clubs: "T9" },
        east: { spades: "5432", hearts: "5432", diamonds: "32", clubs: "432" },
        south: { spades: "T98", hearts: "T9", diamonds: "AKQJ", clubs: "AKQJ" },
        west: { spades: "76", hearts: "876", diamonds: "7654", clubs: "8765" },
    };
    ctx.loadAllBoardsFromHandRecordPdf = async (bytes) => {
        if (bytes && bytes.byteLength === 1) {
            await new Promise((resolve) => {
                releaseSlowParse = resolve;
            });
            return [{ boardNumber: "99", hands: slowPdfHands }];
        }
        return [
            {
                boardNumber: "1",
                hands: {
                    north: {
                        spades: "AJ7",
                        hearts: "QT3",
                        diamonds: "T7",
                        clubs: "QJT86",
                    },
                    east: {
                        spades: "82",
                        hearts: "9764",
                        diamonds: "K85",
                        clubs: "A742",
                    },
                    south: {
                        spades: "KQ64",
                        hearts: "K",
                        diamonds: "QJ642",
                        clubs: "K95",
                    },
                    west: {
                        spades: "T953",
                        hearts: "AJ852",
                        diamonds: "A93",
                        clubs: "3",
                    },
                },
            },
        ];
    };
    let resolveFastRead;
    const slowFile = {
        name: "slow.pdf",
        type: "application/pdf",
        arrayBuffer: async () => new Uint8Array([1]).buffer,
    };
    const fastFile = {
        name: "fast.pdf",
        type: "application/pdf",
        arrayBuffer: () =>
            new Promise((resolve) => {
                resolveFastRead = resolve;
            }),
    };
    const input = { files: [slowFile] };

    const first = ctx.handleDealFileSelected(input);
    await Promise.resolve();
    await Promise.resolve();
    input.files = [fastFile];
    const second = ctx.handleDealFileSelected(input);
    await Promise.resolve();
    assert.match(
        document.element("hand-record-status").textContent,
        /Reading PDF/i
    );
    assert.equal(document.element("hand-record").hidden, false);

    releaseSlowParse();
    await first;

    assert.match(
        document.element("hand-record-status").textContent,
        /Reading PDF/i
    );
    assert.equal(document.element("hand-record").hidden, false);

    resolveFastRead(new Uint8Array([2, 3]).buffer);
    await second;
    assert.equal(document.element("north_spades").value, "AJ7");
});

test("loadHandRecordFromFile clears a prior single-board session before progress", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    ctx.handRecordBoards = [
        {
            boardNumber: "17",
            hands: {
                north: { spades: "942", hearts: "Q98532", diamonds: "43", clubs: "A8" },
                east: { spades: "JT653", hearts: "", diamonds: "652", clubs: "JT976" },
                south: { spades: "Q87", hearts: "KJ64", diamonds: "A8", clubs: "Q432" },
                west: { spades: "AK", hearts: "AT7", diamonds: "KQJT97", clubs: "K5" },
            },
        },
    ];
    ctx.handRecordIndex = 0;
    ctx.updateHandRecordNav();

    let resolveParse;
    const parseStarted = new Promise((resolve) => {
        resolveParse = resolve;
    });
    ctx.loadAllBoardsFromHandRecordPdf = () => {
        resolveParse();
        return new Promise(() => {});
    };

    const pending = ctx.loadHandRecordFromFile({
        name: "next.pdf",
        type: "application/pdf",
        arrayBuffer: async () => new ArrayBuffer(4),
    });
    await parseStarted;

    assert.equal(ctx.handRecordBoards.length, 0);
    assert.match(document.element("hand-record-status").textContent, /Reading PDF|Parsing/i);
    assert.equal(document.element("hand-record").hidden, false);
    // Leave the hung parse; generation isolation is covered elsewhere.
    void pending;
});

test("refreshDdTable clears Computing when abandoning a stale PBN", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        requestAnimationFrame(cb) {
            return setTimeout(cb, 0);
        },
    });
    ctx.setDdTableComputingDelayMs(80);
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall() {
            return 1;
        },
        getValue() {
            return 9;
        },
    });
    ctx.fillFormWithTestData(neswFromPbn(PART_SCORE_PBN));
    await new Promise((resolve) => setTimeout(resolve, 120));
    document.element("result-table").rows[1].cells[1].innerHTML = "";

    const first = ctx.refreshDdTable();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Edit mid-grace without scheduling an immediate trailing solve.
    ctx.setDealSolveDebounceMs(500);
    document.setValue("north_spades", "AQ8");
    document.setValue("north_hearts", "5AK976");
    await first;

    assert.doesNotMatch(document.element("result").innerHTML, /Computing/i);
});

test("refreshDdTable abandons a stale PBN after the Computing grace period", async () => {
    // Arrange: a slow grace period so an import can change the diagram mid-wait.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        requestAnimationFrame(cb) {
            return setTimeout(cb, 0);
        },
    });
    ctx.setDdTableComputingDelayMs(80);
    const seenPbn = [];
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall(_name, _ret, _args, args) {
            seenPbn.push(args[0]);
            return 1;
        },
        getValue() {
            return 9;
        },
    });
    ctx.fillFormWithTestData(neswFromPbn(PART_SCORE_PBN));
    await new Promise((resolve) => setTimeout(resolve, 120));
    document.element("result-table").rows[1].cells[1].innerHTML = "";
    seenPbn.length = 0;

    // Act: start a solve, then import a different deal during the grace wait.
    const first = ctx.refreshDdTable();
    await new Promise((resolve) => setTimeout(resolve, 20));
    ctx.importDealFromText(
        '[Deal "N:AKQJ.AKQJ.T98.T9 5432.5432.32.432 T98.T9.AKQJ.AKQJ 76.876.7654.8765"]'
    );
    await first;
    await new Promise((resolve) => setTimeout(resolve, 120));

    // Assert: WASM must not run for the pre-import PBN after the diagram changed.
    assert.ok(
        seenPbn.every((pbn) => !pbn.includes("AQ85")),
        "stale part-score PBN must not be solved after import; saw " +
            JSON.stringify(seenPbn)
    );
    assert.ok(
        seenPbn.some((pbn) => pbn.includes("AKQJ")),
        "imported deal should still be solved; saw " + JSON.stringify(seenPbn)
    );
    assert.equal(document.element("north_spades").value, "AKQJ");
});

test("importDealFromText rejects a hand with more than four suit components", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    document.setValue("north_spades", "T");

    const err = ctx.importDealFromText(
        '[Deal "N:AKQJ.AKQJ.T98.T9.2 5432.5432.32.432 T98.T9.AKQJ.AKQJ 76.876.7654.8765"]'
    );

    assert.notEqual(err, "");
    assert.match(err, /deal|hand|suit|invalid|malformed/i);
    assert.equal(document.element("north_spades").value, "T");
});

test("importDealFromText rejects a hand with an illegal rank character", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    document.setValue("north_spades", "T");

    // X would be stripped by sortPips, leaving a 13-card looking hand.
    const err = ctx.importDealFromText(
        '[Deal "N:AKQJ.AKQJ.T98X.T9 5432.5432.32.432 T98.T9.AKQJ.AKQJ 76.876.7654.8765"]'
    );

    assert.notEqual(err, "");
    assert.match(err, /deal|hand|rank|pip|invalid|malformed/i);
    assert.equal(document.element("north_spades").value, "T");
});

test("handleDealFileSelected keeps an import error over a stale Computing status", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        requestAnimationFrame(cb) {
            return setTimeout(cb, 0);
        },
    });
    ctx.setDdTableComputingDelayMs(80);
    ctx.loadDdsModule = async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return {
            _malloc: () => 0,
            _free() {},
            ccall() {
                return 1;
            },
            getValue() {
                return 9;
            },
        };
    };
    ctx.fillFormWithTestData(neswFromPbn(PART_SCORE_PBN));
    await new Promise((resolve) => setTimeout(resolve, 120));
    document.element("result-table").rows[1].cells[1].innerHTML = "";

    const first = ctx.refreshDdTable();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await ctx.handleDealFileSelected({
        files: [{ text: async () => "not a bridge deal file" }],
    });
    await first;
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.match(document.element("result").innerHTML, /PBN|LIN|DLM|sol-style/i);
    assert.doesNotMatch(document.element("result").innerHTML, /Computing|Solved/i);
});

test("refreshDdTable still solves when the tab is hidden", async () => {
    const document = createMockDocument();
    document.visibilityState = "hidden";
    let rAFScheduled = false;
    const ctx = loadDdsWeb(document, {
        requestAnimationFrame() {
            rAFScheduled = true;
            // Never invoke the callback — hidden tabs may pause rAF.
            return 1;
        },
    });
    ctx.setDdTableComputingDelayMs(0);
    let solved = false;
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall() {
            solved = true;
            return 1;
        },
        getValue() {
            return 9;
        },
    });
    ctx.fillFormWithTestData(neswFromPbn(PART_SCORE_PBN));
    await withTimeout(
        ctx.refreshDdTable(),
        500,
        "refreshDdTable hung while visibilityState was hidden"
    );

    assert.equal(solved, true);
    assert.equal(rAFScheduled, false);
});

test("parseFirstDealFromText accepts an optional sol-style board-number prefix", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const deal = ctx.parseFirstDealFromText(
        "1. T5.K4.652.A98542 K6.QJT976.QT7.Q6 432.A.AKJ93.JT73 AQJ987.8532.84.K:6565\n"
    );
    assert.equal(deal.north, "T5.K4.652.A98542");
    assert.equal(deal.west, "AQJ987.8532.84.K");
});

test("parseFirstDealFromText does not treat a leading numeric pip as a board number", () => {
    const ctx = loadDdsWeb(createMockDocument());
    // Without requiring whitespace after "<n>.", the "2." spade holding is
    // mistaken for a board-number prefix and the line fails to parse.
    const deal = ctx.parseFirstDealFromText(
        "2543.5432.32.432 AKQJT9876.AKQJ.. .T9876.AKQJT987. ..654.AKQJT98765\n"
    );
    assert.equal(deal.north, "5432.5432.32.432");
    assert.equal(deal.east, "AKQJT9876.AKQJ..");
});

test("parseFirstDealFromText rejects a LIN deal with more than four hands", () => {
    const ctx = loadDdsWeb(createMockDocument());
    // Four valid S,W,N,E hands plus a fifth garbage hand must not silently
    // import only the first four.
    const fourHands =
        "S27AH3489TD5JC45J,S358QKH56D4KAC3QK,S4JH2JQD2678TC678,ST96HAK7DQ93CAT92";
    const deal = ctx.parseFirstDealFromText("md|3" + fourHands + "|");
    assert.equal(deal.north, "J4.QJ2.T8762.876");

    assert.throws(
        () =>
            ctx.parseFirstDealFromText(
                "md|3" + fourHands + ",SEXTRA|"
            ),
        /PBN|LIN|DLM|sol-style|malformed|hands/i
    );
});

test("parseFirstDealFromText rejects a LIN hand with an illegal character", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.throws(
        () =>
            ctx.parseFirstDealFromText(
                "md|3SQ953HJ84D6CQ9843,S64HA96DT2CAKJ652,ST82HT5DAKJ743CT7X,|"
            ),
        /LIN|malformed|illegal|invalid|character/i
    );
});

test("updateActionButtons clears a pending Computing timer from a prior solve", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        requestAnimationFrame(cb) {
            return setTimeout(cb, 0);
        },
    });
    ctx.setDdTableComputingDelayMs(80);
    let releaseModule;
    ctx.loadDdsModule = () =>
        new Promise((resolve) => {
            releaseModule = resolve;
        });
    ctx.fillFormWithTestData(neswFromPbn(PART_SCORE_PBN));
    await new Promise((resolve) => setTimeout(resolve, 120));
    document.element("result-table").rows[1].cells[1].innerHTML = "";
    document.element("result").innerHTML = "";

    const first = ctx.refreshDdTable();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Keep the deal complete so only a debounced trailing solve is scheduled.
    ctx.setDealSolveDebounceMs(500);
    document.setValue("north_spades", "AQ58");
    ctx.updateActionButtons();
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.doesNotMatch(
        document.element("result").innerHTML,
        /Computing/i,
        "stale Computing timer must not paint after a diagram edit"
    );

    releaseModule({
        _malloc: () => 0,
        _free() {},
        ccall() {
            return 1;
        },
        getValue() {
            return 9;
        },
    });
    await first;
});

test("invalidateActiveDdTableRequest clears painted Computing but keeps other status", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    document.element("result").innerHTML = "Computing&hellip;";

    ctx.invalidateActiveDdTableRequest();

    assert.equal(document.element("result").innerHTML, "");

    document.element("result").innerHTML = "Solved in 12 ms.";
    ctx.invalidateActiveDdTableRequest();
    assert.equal(document.element("result").innerHTML, "Solved in 12 ms.");

    document.element("result").innerHTML = "No PBN, LIN, DLM, dtest, or sol-style deal found in the file.";
    ctx.invalidateActiveDdTableRequest();
    assert.match(document.element("result").innerHTML, /PBN|LIN|DLM|sol-style/);
});

test("failed file import cancels a pending debounced solve", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        requestAnimationFrame(cb) {
            return setTimeout(cb, 0);
        },
    });
    let ccallCount = 0;
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall() {
            ccallCount += 1;
            return 1;
        },
        getValue() {
            return 9;
        },
    });
    ctx.fillFormWithTestData(neswFromPbn(PART_SCORE_PBN));
    await new Promise((resolve) => setTimeout(resolve, 80));
    ccallCount = 0;

    // Arm a trailing solve, then fail a file import before it fires.
    ctx.setDealSolveDebounceMs(100);
    document.setValue("north_spades", "AQ58");
    ctx.updateActionButtons();
    assert.notEqual(
        document.element("result").innerHTML,
        "sentinel",
        "precondition: debounce arming does not require a status sentinel"
    );

    await ctx.handleDealFileSelected({
        files: [{ text: async () => "not a bridge deal file" }],
    });
    const statusAfterImport = document.element("result").innerHTML;
    assert.match(statusAfterImport, /PBN|LIN|DLM|sol-style/i);

    await new Promise((resolve) => setTimeout(resolve, 200));

    assert.equal(
        document.element("result").innerHTML,
        statusAfterImport,
        "debounced solve must not overwrite the import error"
    );
    assert.equal(ccallCount, 0, "debounced solve must not run after import failure");
});

test("importDealFromText accepts a PBN void suit marked with a dash", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const err = ctx.importDealFromText(
        '[Deal "N:QT9.A8765432.KJ.- KJ.-.A8765432.QT9 A8765432.QT9.-.KJ -.KJ.QT9.A8765432"]'
    );
    assert.equal(err, "");
    assert.equal(document.element("north_clubs").value, "");
    assert.equal(document.element("east_hearts").value, "");
    assert.equal(document.element("west_spades").value, "");
});

test("paintStatusFrame resolves if the tab hides before the second animation frame", async () => {
    const document = createMockDocument();
    document.visibilityState = "visible";
    let frames = 0;
    const ctx = loadDdsWeb(document, {
        requestAnimationFrame(cb) {
            frames += 1;
            if (frames === 1) {
                document.visibilityState = "hidden";
                setTimeout(cb, 0);
                return 1;
            }
            // A hung second frame would block the solve queue without a fallback.
            return 2;
        },
    });

    await withTimeout(
        ctx.paintStatusFrame(),
        200,
        "paintStatusFrame hung after the tab became hidden mid-wait"
    );
});

test("failed file import stops an in-flight solve job from continuing", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        requestAnimationFrame(cb) {
            return setTimeout(cb, 0);
        },
    });
    ctx.setDdTableComputingDelayMs(80);
    let ccallCount = 0;
    ctx.loadDdsModule = async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return {
            _malloc: () => 0,
            _free() {},
            ccall() {
                ccallCount += 1;
                return 1;
            },
            getValue() {
                return 9;
            },
        };
    };
    ctx.fillFormWithTestData(neswFromPbn(PART_SCORE_PBN));
    document.element("result-table").rows[1].cells[1].innerHTML = "9";
    ctx.onContractSelect("north", "C");

    const solve = ctx.scheduleDealSolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await ctx.handleDealFileSelected({
        files: [{ text: async () => "not a bridge deal file" }],
    });
    await withTimeout(solve, 500, "solve job did not finish after import failure");
    await new Promise((resolve) => setTimeout(resolve, 120));

    assert.match(document.element("result").innerHTML, /PBN|LIN|DLM|sol-style/i);
    assert.equal(ccallCount, 0, "solve job must not continue after import failure");
});

test("invalidateActiveDdTableRequest clears dealSolvePending so a coalesced job stops", async () => {
    // Arrange: a queued direct solve sets dealSolvePending while the worker is
    // mid-refresh; invalidation must clear that flag or the worker continues
    // immediately and can overwrite an import error.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        requestAnimationFrame(cb) {
            return setTimeout(cb, 0);
        },
    });
    let releaseModule;
    let ccallCount = 0;
    ctx.loadDdsModule = () =>
        new Promise((resolve) => {
            releaseModule = () =>
                resolve({
                    _malloc: () => 0,
                    _free() {},
                    ccall() {
                        ccallCount += 1;
                        return 1;
                    },
                    getValue() {
                        return 9;
                    },
                });
        });
    ctx.fillFormWithTestData(neswFromPbn(PART_SCORE_PBN));
    await new Promise((resolve) => setTimeout(resolve, 10));

    const solve = ctx.scheduleDealSolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Coalesce another direct schedule while the first refresh is still waiting.
    ctx.scheduleDealSolve();
    await ctx.handleDealFileSelected({
        files: [{ text: async () => "not a bridge deal file" }],
    });
    releaseModule();
    await withTimeout(solve, 500, "solve job did not finish after invalidate");
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.match(document.element("result").innerHTML, /PBN|LIN|DLM|sol-style/i);
    assert.equal(
        ccallCount,
        0,
        "coalesced pending flag must not restart work after invalidate"
    );
});

test("failed file import invalidates an in-flight play-position solve", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        requestAnimationFrame(cb) {
            return setTimeout(cb, 0);
        },
    });
    ctx.loadDdsModule = async () => ({
        _malloc: () => 0,
        _free() {},
        ccall() {
            return 1;
        },
        getValue() {
            return 9;
        },
    });
    ctx.fillFormWithTestData(neswFromPbn(PART_SCORE_PBN));
    await new Promise((resolve) => setTimeout(resolve, 80));
    document.element("result-table").rows[1].cells[1].innerHTML = "9";

    let releasePlay;
    let playStarted = false;
    ctx.solvePlayPosition = () =>
        new Promise((resolve, reject) => {
            playStarted = true;
            releasePlay = () => reject(new Error("stale play failure"));
        });
    ctx.handleResultTableClick({
        target: {
            closest() {
                return document.element("result-table").rows[1].cells[1];
            },
        },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(playStarted, true);
    assert.equal(ctx.isPlayMode(), true);

    await ctx.handleDealFileSelected({
        files: [{ text: async () => "not a bridge deal file" }],
    });
    releasePlay();
    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.match(document.element("result").innerHTML, /PBN|LIN|DLM|sol-style/i);
    assert.doesNotMatch(document.element("result").innerHTML, /stale play failure/i);
});

test("nextDirection and prevDirection walk NESW clockwise", () => {
    const ctx = loadDdsWeb(createMockDocument());

    assert.equal(ctx.nextDirection("north"), "east");
    assert.equal(ctx.nextDirection("east"), "south");
    assert.equal(ctx.nextDirection("south"), "west");
    assert.equal(ctx.nextDirection("west"), "north");
    assert.equal(ctx.prevDirection("north"), "west");
    assert.equal(ctx.prevDirection("west"), "south");
});

test("winningPlay prefers higher rank then trump", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const trick = [
        { seat: "west", key: "S2" },
        { seat: "north", key: "SA" },
        { seat: "east", key: "HK" },
        { seat: "south", key: "H3" },
    ];

    assert.equal(ctx.winningPlay(trick, null).seat, "north");
    assert.equal(ctx.winningPlay(trick, "H").seat, "east");
});

test("formatPlayDiff renders equals plus and minus", () => {
    const ctx = loadDdsWeb(createMockDocument());

    assert.equal(ctx.formatPlayDiff(0), "=");
    assert.equal(ctx.formatPlayDiff(2), "+2");
    assert.equal(ctx.formatPlayDiff(-3), "\u20133");
});

test("playDiffFromSolverScore projects declarer total vs target", () => {
    const ctx = loadDdsWeb(createMockDocument());

    // South declares; West to play; EW side-to-play score 7 of 13 remaining;
    // no tricks cashed yet; target 9 → declarer gets 6 → diff -3.
    assert.equal(
        ctx.playDiffFromSolverScore({
            declarer: "south",
            seatToPlay: "west",
            nsTricks: 0,
            ewTricks: 0,
            remainingTricks: 13,
            sideToPlayScore: 7,
            targetTricks: 9,
        }),
        -3
    );

    // After NS took 2; North to play; NS score 5 of 11 remaining; target 9 →
    // projected 7 → diff -2.
    assert.equal(
        ctx.playDiffFromSolverScore({
            declarer: "south",
            seatToPlay: "north",
            nsTricks: 2,
            ewTricks: 0,
            remainingTricks: 11,
            sideToPlayScore: 5,
            targetTricks: 9,
        }),
        -2
    );
});

function partScoreHands(ctx) {
    // Matches SAMPLE_DEALS["part_score"].pbn / PART_SCORE_PBN.
    const fields = fieldsFromPbn(PART_SCORE_PBN);
    const suitLetter = { spades: "S", hearts: "H", diamonds: "D", clubs: "C" };
    const hands = {};
    for (const direction of DIRECTIONS) {
        const keys = [];
        for (const suit of SUITS) {
            for (const pip of fields[`${direction}_${suit}`]) {
                keys.push(suitLetter[suit] + pip);
            }
        }
        hands[direction] = cardsFromKeys(ctx, keys);
    }
    return hands;
}

test("createPlayState starts with opening leader and empty history", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const hands = partScoreHands(ctx);

    const state = ctx.createPlayState({
        hands,
        declarer: "south",
        denomination: "N",
        targetTricks: 6,
    });

    assert.equal(state.leadSeat, "west");
    assert.equal(state.declarer, "south");
    assert.equal(state.denomination, "N");
    assert.equal(state.targetTricks, 6);
    assert.equal(state.trumpLetter, null);
    assert.equal(state.history.length, 0);
    const replay = ctx.replayPlayState(state);
    assert.equal(replay.seat, "west");
    assert.equal(replay.nsTricks, 0);
    assert.equal(replay.ewTricks, 0);
    assert.equal(replay.trick.length, 0);
});

test("replayPlayState advances seat and scores completed tricks", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const state = ctx.createPlayState({
        hands: partScoreHands(ctx),
        declarer: "south",
        denomination: "N",
        targetTricks: 6,
    });
    state.history = [
        { seat: "west", key: "SK", auto: false },
        { seat: "north", key: "SA", auto: false },
        { seat: "east", key: "ST", auto: false },
        { seat: "south", key: "S2", auto: false },
        { seat: "north", key: "HA", auto: false },
    ];

    const replay = ctx.replayPlayState(state);
    assert.equal(replay.nsTricks, 1);
    assert.equal(replay.ewTricks, 0);
    assert.equal(replay.seat, "east");
    assert.equal(replay.trick.length, 1);
    assert.equal(replay.trick[0].key, "HA");
});

test("solverPositionFromPlay strips played and current-trick cards", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const state = ctx.createPlayState({
        hands: partScoreHands(ctx),
        declarer: "south",
        denomination: "N",
        targetTricks: 6,
    });
    state.history = [{ seat: "west", key: "SK", auto: false }];

    const pos = ctx.solverPositionFromPlay(state);
    assert.equal(pos.first, 3); // West led
    assert.equal(pos.trickSuits.join(","), "0,0,0");
    assert.equal(pos.trickRanks.join(","), "13,0,0");
    assert.equal(pos.seatToPlay, "north");
    assert.equal(pos.remainingTricks, 13);
    assert.equal(
        pos.remainingHands.west.some((c) => c.key() === "SK"),
        false
    );
    assert.match(pos.pbn, /643\.T8\.AK742\.T5/);
});

test("solverPositionFromPlay remainingTricks matches equal short deal length", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const state = ctx.createPlayState({
        hands: handsFromKeys(ctx, {
            north: ["SA", "HA"],
            east: ["SK", "HK"],
            south: ["SQ", "HQ"],
            west: ["SJ", "HJ"],
        }),
        declarer: "south",
        denomination: "N",
        targetTricks: 1,
    });

    assert.equal(ctx.solverPositionFromPlay(state).remainingTricks, 2);

    state.history = [
        { seat: "west", key: "SJ", auto: false },
        { seat: "north", key: "SA", auto: false },
        { seat: "east", key: "SK", auto: false },
        { seat: "south", key: "SQ", auto: false },
    ];
    assert.equal(ctx.solverPositionFromPlay(state).remainingTricks, 1);
});

test("appendPlay and undoLastChoice remove auto plays together", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const state = ctx.createPlayState({
        hands: partScoreHands(ctx),
        declarer: "south",
        denomination: "N",
        targetTricks: 6,
    });

    ctx.appendPlay(state, "west", "SK", false);
    ctx.appendPlay(state, "north", "SA", true);
    assert.equal(state.history.length, 2);

    ctx.undoLastChoice(state);
    assert.equal(state.history.length, 0);
});

test("play mode exposes undo APIs without an Undo button", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(typeof ctx.undoPlay, "function");
    assert.equal(typeof ctx.undoLastChoice, "function");
    assert.equal(typeof ctx.handlePlayUndoKeyDown, "function");
    assert.equal(typeof ctx.handlePlayHistoryUndo, "function");
    assert.equal(ctx.undoTrickPlay, undefined);
    assert.equal(ctx.undoCurrentTrick, undefined);
    assert.equal(ctx.document.getElementById("undo-play"), null);
});

test("pageLoad wires play undo to Cmd/Ctrl-Z and beforeinput historyUndo", () => {
    const document = createMockDocument();
    const types = [];
    const original = document.addEventListener.bind(document);
    document.addEventListener = (type, listener) => {
        types.push(type);
        return original(type, listener);
    };
    const ctx = loadDdsWeb(document);
    ctx.pageLoad();
    assert.ok(types.includes("keydown"), "pageLoad listens for keydown");
    assert.ok(types.includes("beforeinput"), "pageLoad listens for beforeinput");
});

test("Cmd/Ctrl-Z undoes the last play choice in play mode", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
        solvePlayPosition() {
            return Promise.resolve({ SK: 0 });
        },
    });
    assert.equal(ctx.startPlay("south", "N", 6), true);
    ctx.playState.pendingDiffs = { SK: 0 };
    assert.equal(ctx.tryPlayCard("west", "SK", false), true);
    assert.equal(ctx.playState.history.length, 1);

    let prevented = false;
    ctx.handlePlayUndoKeyDown({
        key: "z",
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        preventDefault() {
            prevented = true;
        },
    });
    assert.equal(prevented, true);
    assert.equal(ctx.playState.history.length, 0);

    ctx.playState.pendingDiffs = { SK: 0 };
    assert.equal(ctx.tryPlayCard("west", "SK", false), true);
    prevented = false;
    ctx.handlePlayUndoKeyDown({
        key: "z",
        metaKey: false,
        ctrlKey: true,
        shiftKey: false,
        preventDefault() {
            prevented = true;
        },
    });
    assert.equal(prevented, true);
    assert.equal(ctx.playState.history.length, 0);
});

test("Shift-Cmd/Ctrl-Z does not undo play (redo chord)", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    assert.equal(ctx.startPlay("south", "N", 6), true);
    ctx.playState.pendingDiffs = { SK: 0 };
    assert.equal(ctx.tryPlayCard("west", "SK", false), true);

    let prevented = false;
    ctx.handlePlayUndoKeyDown({
        key: "z",
        metaKey: true,
        ctrlKey: false,
        shiftKey: true,
        preventDefault() {
            prevented = true;
        },
    });
    assert.equal(prevented, false);
    assert.equal(ctx.playState.history.length, 1);
});

test("beforeinput historyUndo undoes the last play choice when emitted", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    assert.equal(ctx.startPlay("south", "N", 6), true);
    ctx.playState.pendingDiffs = { SK: 0 };
    assert.equal(ctx.tryPlayCard("west", "SK", false), true);

    let prevented = false;
    ctx.handlePlayHistoryUndo({
        inputType: "historyUndo",
        preventDefault() {
            prevented = true;
        },
    });
    assert.equal(prevented, true);
    assert.equal(ctx.playState.history.length, 0);
});

test("play undo shortcuts are ignored outside play mode", () => {
    const ctx = loadDdsWeb(createMockDocument());
    let prevented = false;
    ctx.handlePlayUndoKeyDown({
        key: "z",
        metaKey: true,
        preventDefault() {
            prevented = true;
        },
    });
    assert.equal(prevented, false);
    prevented = false;
    ctx.handlePlayHistoryUndo({
        inputType: "historyUndo",
        preventDefault() {
            prevented = true;
        },
    });
    assert.equal(prevented, false);
});

test("playDiffMapFromSolverOutput converts scores to contract diffs", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const out = [2, 0, 14, 7, 0, 12, 6]; // SA → 7, SQ → 6 for side to play (EW)

    const map = ctx.playDiffMapFromSolverOutput(out, {
        declarer: "south",
        seatToPlay: "west",
        nsTricks: 0,
        ewTricks: 0,
        remainingTricks: 13,
        targetTricks: 6,
    });

    // EW 7 → NS 6 → diff 0; EW 6 → NS 7 → diff +1
    assert.equal(map.SA, 0);
    assert.equal(map.SQ, 1);
});

test("playDiffMapFromSolverOutput keeps absolute side tricks for partial deals", () => {
    // Partial deals have no contract; badges show the side's projected total
    // (already won + remaining if that card is played), not +/−/= vs a target.
    const ctx = loadDdsWeb(createMockDocument());
    const out = [2, 0, 14, 3, 0, 12, 2]; // SA → 3, SQ → 2 remaining

    const opening = ctx.playDiffMapFromSolverOutput(out, {
        declarer: "south",
        seatToPlay: "west",
        nsTricks: 0,
        ewTricks: 0,
        remainingTricks: 5,
        targetTricks: 2,
        absoluteSideTricks: true,
    });
    assert.equal(opening.SA, 3);
    assert.equal(opening.SQ, 2);

    // After EW won 1; remaining scores still 3/2 → projected totals 4/3.
    const mid = ctx.playDiffMapFromSolverOutput(out, {
        declarer: "south",
        seatToPlay: "west",
        nsTricks: 0,
        ewTricks: 1,
        remainingTricks: 4,
        targetTricks: 2,
        absoluteSideTricks: true,
    });
    assert.equal(mid.SA, 4);
    assert.equal(mid.SQ, 3);
});

test("playDealCardCount and isPlayHistoryComplete use the deal size", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const state = ctx.createPlayState({
        hands: handsFromKeys(ctx, {
            north: ["SA", "HA"],
            east: ["SK", "HK"],
            south: ["SQ", "HQ"],
            west: ["SJ", "HJ"],
        }),
        declarer: "south",
        denomination: "N",
        targetTricks: 1,
        leadSeat: "west",
    });

    assert.equal(ctx.playDealCardCount(state), 8);
    assert.equal(ctx.isPlayHistoryComplete(state), false);

    state.history = new Array(8).fill(null).map((_, i) => ({
        seat: ["west", "north", "east", "south"][i % 4],
        key: "XX",
        auto: false,
    }));
    assert.equal(ctx.isPlayHistoryComplete(state), true);
});

test("renderPlayScore marks final when all partial-deal cards are played", () => {
    const document = createMockDocument({
        north_spades: "A",
        east_hearts: "A",
        south_diamonds: "A",
        west_clubs: "A",
    });
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    assert.equal(ctx.startPlay("south", "N", 1, "west"), true);
    ctx.playState.history = [
        { seat: "west", key: "CA", auto: false },
        { seat: "north", key: "SA", auto: false },
        { seat: "east", key: "HA", auto: false },
        { seat: "south", key: "DA", auto: false },
    ];
    ctx.renderPlayUi();
    assert.match(document.element("play-score").textContent, /\(final\)/);
});

test("createPlayState uses absolute side-trick badges for short deals", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const short = ctx.createPlayState({
        hands: handsFromKeys(ctx, {
            north: ["SA"],
            east: ["HA"],
            south: ["DA"],
            west: ["CA"],
        }),
        declarer: "south",
        denomination: "N",
        targetTricks: 1,
    });
    assert.equal(short.absoluteSideTricks, true);

    const full = ctx.createPlayState({
        hands: partScoreHands(ctx),
        declarer: "south",
        denomination: "N",
        targetTricks: 6,
    });
    assert.equal(full.absoluteSideTricks, false);
});

test("playBadgeMapFromPending shows absolute numerals for partial deals", () => {
    const ctx = loadDdsWeb(createMockDocument());

    const absolute = ctx.playBadgeMapFromPending({ SA: 3, SQ: 2 }, true);
    assert.equal(absolute.SA, "3");
    assert.equal(absolute.SQ, "2");

    const relative = ctx.playBadgeMapFromPending({ SA: 0, SQ: 1 }, false);
    assert.equal(relative.SA, "=");
    assert.equal(relative.SQ, "+1");
});

test("isLegalPlayCard requires seat to play and pending diff", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const state = ctx.createPlayState({
        hands: partScoreHands(ctx),
        declarer: "south",
        denomination: "N",
        targetTricks: 6,
    });
    state.pendingDiffs = { SK: 0, HT: -1 };

    assert.equal(ctx.isLegalPlayCard(state, "west", "SK"), true);
    assert.equal(ctx.isLegalPlayCard(state, "west", "SA"), false);
    assert.equal(ctx.isLegalPlayCard(state, "north", "SK"), false);
});

test("targetTricksFromCell parses numeric cell text", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(ctx.targetTricksFromCell({ textContent: "9", innerHTML: "9" }), 9);
    assert.equal(ctx.targetTricksFromCell({ textContent: "", innerHTML: "<br>" }), null);
});

test("undoPlay invalidates in-flight play solves so stale results cannot apply", async () => {
    // Arrange: play mode with one slow solve; do not schedule replacements so
    // only the stale request can complete.
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    let releaseSolve;
    const blocked = new Promise((resolve) => {
        releaseSolve = resolve;
    });
    ctx.solvePlayPosition = async () => {
        await blocked;
        return { SK: 0 };
    };
    ctx.scheduleDealSolve = () => Promise.resolve();

    assert.equal(ctx.startPlay("south", "N", 6), true);
    void ctx.refreshPlayTricks();
    const staleId = ctx.leadTricksRequestId;

    ctx.playState.pendingDiffs = { SK: 0 };
    assert.equal(ctx.tryPlayCard("west", "SK", false), true);
    ctx.undoPlay();
    assert.ok(ctx.leadTricksRequestId > staleId);
    assert.equal(ctx.playState.history.length, 0);
    assert.equal(ctx.playState.pendingDiffs, null);

    // Act: stale solve finishes after undo.
    releaseSolve();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Assert: must not repaint badges or append via auto-play.
    assert.equal(ctx.playState.history.length, 0);
    assert.equal(ctx.playState.pendingDiffs, null);
});

test("startPlay does not nest scheduleDealSolve", () => {
    // applyResultCellSelection / the deal-solve worker already schedule; a
    // nested call from startPlay doubles the opening-position SolveBoard.
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    let scheduled = 0;
    // Assign after load so we overwrite the real scheduleDealSolve export.
    ctx.scheduleDealSolve = () => {
        scheduled += 1;
        return Promise.resolve();
    };

    assert.equal(ctx.startPlay("south", "N", 6), true);
    assert.equal(scheduled, 0);
});

test("startPlay shows contract-relative play hint for a full deal", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    loadSampleDeal(ctx, "part_score");
    const hint = document.element("play-hint");
    hint.textContent = "stale";

    assert.equal(ctx.startPlay("south", "N", 6), true);

    assert.match(hint.textContent, /contract ends/);
    assert.match(hint.textContent, /=\s*,\s*\+N/);
    assert.match(hint.textContent, /best play and defense/);
    assert.match(hint.textContent, /⌘\/Ctrl-Z|Ctrl-Z/);
    assert.doesNotMatch(hint.textContent, /side'?s trick total|trick total/i);
});

test("startPlay shows absolute trick-total play hint for a partial deal", () => {
    const document = createMockDocument({
        north_spades: "A",
        east_hearts: "K",
        south_diamonds: "Q",
        west_clubs: "J",
    });
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    const hint = document.element("play-hint");
    hint.textContent =
        "Drag a highlighted card onto the trick (or click it). " +
        "Each card shows how the contract ends (=, +N, –N) with best play and defense. " +
        "Undo with ⌘/Ctrl-Z.";

    assert.equal(ctx.startPlay("north", "S", 1, "north"), true);
    assert.equal(ctx.playState.absoluteSideTricks, true);

    assert.match(hint.textContent, /trick total/i);
    assert.match(hint.textContent, /best play and defense/);
    assert.doesNotMatch(hint.textContent, /contract ends/);
    assert.doesNotMatch(hint.textContent, /\+N/);
    assert.match(hint.textContent, /⌘\/Ctrl-Z|Ctrl-Z/);
});

test("startPlay and exitPlay toggle play chrome and trick status", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });

    assert.equal(ctx.startPlay("south", "N", 6), true);
    assert.equal(ctx.isPlayMode(), true);
    assert.equal(document.body.classList.contains("playing"), true);
    assert.equal(document.element("play-bar").hidden, false);
    assert.equal(document.element("trick-status").hidden, false);
    assert.equal(document.element("play-score").hidden, false);
    assert.equal(document.element("play-score").textContent, "NS 0 – EW 0");
    assert.equal(document.element("deck-status").hidden, true);

    ctx.playState.pendingDiffs = { SK: 0 };
    assert.equal(ctx.tryPlayCard("west", "SK", false), true);
    assert.match(document.element("trick-status").innerHTML, /K/);
    assert.equal(ctx.playState.history.length, 1);

    ctx.exitPlay();
    assert.equal(ctx.isPlayMode(), false);
    assert.equal(document.body.classList.contains("playing"), false);
    assert.equal(document.element("deck-status").hidden, false);
});

test("handCardHtml marks legal play cards as playable in play mode", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.playState = ctx.createPlayState({
        hands: partScoreHands(ctx),
        declarer: "south",
        denomination: "N",
        targetTricks: 6,
    });
    ctx.playState.pendingDiffs = { SK: 0 };

    const html = ctx.handCardHtml("west", new ctx.Card("spades", "K"), 0, "=");
    assert.match(html, /hand-card-playable/);
    assert.match(html, /diff-zero/);
    assert.match(html, />=<\/span>/);
});

test("handCardHtml disables non-playable cards in play mode only", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const king = new ctx.Card("spades", "K");
    const queen = new ctx.Card("spades", "Q");

    // Edit mode: every card stays an enabled control.
    assert.doesNotMatch(ctx.handCardHtml("west", king, 0), /\sdisabled\b/);

    ctx.playState = ctx.createPlayState({
        hands: partScoreHands(ctx),
        declarer: "south",
        denomination: "N",
        targetTricks: 6,
    });
    ctx.playState.pendingDiffs = { SK: 0 };

    const playable = ctx.handCardHtml("west", king, 0, "=");
    assert.match(playable, /hand-card-playable/);
    assert.doesNotMatch(playable, /\sdisabled\b/);

    const blocked = ctx.handCardHtml("west", queen, 1);
    assert.doesNotMatch(blocked, /hand-card-playable/);
    assert.match(blocked, /\sdisabled(?:\s|=|>)/);
});

test("renderTrickStatus omits empty seat cells so no blank card chrome shows", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });

    // Arrange / Act: enter play with no cards yet — four empty seat shells
    // would otherwise paint as white bars in the center.
    assert.equal(ctx.startPlay("south", "N", 6), true);
    assert.equal(document.element("trick-status").innerHTML, "");

    ctx.playState.pendingDiffs = { SK: 0 };
    ctx.tryPlayCard("west", "SK", false);
    ctx.playState.pendingDiffs = { SA: 0 };
    ctx.tryPlayCard("north", "SA", false);

    const html = document.element("trick-status").innerHTML;
    assert.match(html, /aria-label="West spade king"/);
    assert.match(html, /aria-label="North spade ace"/);
    // Empty East/South seats must not be in the DOM (no blank card boxes).
    assert.doesNotMatch(html, /trick-e/);
    assert.doesNotMatch(html, /trick-s/);
    assert.equal(document.element("trick-status").getAttribute("aria-live"), "polite");
});

test("trick-status CSS hides empty card shells", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    assert.match(css, /\.trick-status\s+\.trick-card:empty/);
    assert.match(css, /\.trick-status\s+\.trick-card\[hidden\]/);
});

test("exitPlay clears a pending contract even when play has not started", () => {
    // Arrange: user clicked a DD cell before it had a trick count (no play yet).
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    ctx.selectedContractState = { direction: "south", denomination: "N" };
    assert.equal(ctx.isPlayMode(), false);

    // Act: deal clear/load/rotate calls exitPlay while playState is still null.
    ctx.exitPlay();

    // Assert: pending selection must not survive onto the next deal.
    assert.equal(ctx.selectedContract(), null);
    assert.equal(ctx.selectedContractState, null);
});

test("exitPlay clears the selected contract so Edit hands stays in edit mode", async () => {
    // Arrange: play mode with a selected contract; scheduleDealSolve would
    // otherwise call ensurePlayForSelectedContract and re-enter play.
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    ctx.refreshDdTable = async () => {};
    ctx.refreshPlayTricks = async () => {};
    ctx.solvePlayPosition = async () => ({ SK: 0 });

    const southNt = document.element("result-table").rows[3].cells[5];
    southNt.innerHTML = "6";
    southNt.textContent = "6";
    loadSampleDeal(ctx, "part_score");
    ctx.handleResultTableClick({
        target: {
            closest() {
                return southNt;
            },
        },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(ctx.isPlayMode(), true);
    assert.ok(ctx.selectedContract());

    // Act: Edit hands
    ctx.exitPlay();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Assert: stay out of play; contract cell no longer selected.
    assert.equal(ctx.isPlayMode(), false);
    assert.equal(ctx.selectedContract(), null);
    assert.equal(document.element("north_spades").disabled, false);
    assert.equal(southNt.classList.contains("result-cell-selected"), false);
});

test("handCardHtml aria-label includes playable state and contract result", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.playState = ctx.createPlayState({
        hands: partScoreHands(ctx),
        declarer: "south",
        denomination: "N",
        targetTricks: 6,
    });
    ctx.playState.pendingDiffs = { SK: 0, HT: 1, S6: -2 };

    const equals = ctx.handCardHtml("west", new ctx.Card("spades", "K"), 0, "=");
    assert.match(equals, /aria-label="[^"]*playable[^"]*equals[^"]*"/i);

    const plus = ctx.handCardHtml("west", new ctx.Card("hearts", "T"), 0, "+1");
    assert.match(plus, /aria-label="[^"]*playable[^"]*plus 1[^"]*"/i);

    const minus = ctx.handCardHtml("west", new ctx.Card("spades", "6"), 1, "\u20132");
    assert.match(minus, /aria-label="[^"]*playable[^"]*minus 2[^"]*"/i);
});

test("play score stays NS 0 until a trick completes, then updates", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });

    assert.equal(ctx.startPlay("south", "N", 6), true);
    assert.equal(document.element("play-score").hidden, false);
    assert.equal(document.element("play-score").textContent, "NS 0 – EW 0");

    // Incomplete trick: West SK, North SA, East ST — still 0–0.
    ctx.playState.pendingDiffs = { SK: 0 };
    ctx.tryPlayCard("west", "SK", false);
    ctx.playState.pendingDiffs = { SA: 0 };
    ctx.tryPlayCard("north", "SA", false);
    ctx.playState.pendingDiffs = { ST: 0 };
    ctx.tryPlayCard("east", "ST", false);
    assert.equal(document.element("play-score").textContent, "NS 0 – EW 0");

    // Fourth card completes the trick; North's ace wins → NS 1.
    ctx.playState.pendingDiffs = { S2: 0 };
    ctx.tryPlayCard("south", "S2", false);
    assert.equal(document.element("play-score").textContent, "NS 1 – EW 0");
});

// --- Hand-record PDF (BridgeComposer / ACBL) ---

/** Minimal coordinate fixture for board 17 from 262ROTH5F1.pdf (page 1). */
function board17PdfItems() {
    const sp = "\u00aa";
    const ht = "\u00a9";
    const di = "\u00a8";
    const cl = "\u00a7";
    const voidMark = "\u0097";
    return [
        { x: 2556, y: 1344, text: "N Deals" },
        { x: 2954, y: 1330, text: sp },
        { x: 3054, y: 1327, text: "942" },
        { x: 2556, y: 1278, text: "None Vul" },
        { x: 2954, y: 1249, text: ht },
        { x: 3054, y: 1246, text: "Q98532" },
        { x: 2954, y: 1168, text: di },
        { x: 3054, y: 1165, text: "43" },
        { x: 3468, y: 1165, text: "17" },
        { x: 2954, y: 1086, text: cl },
        { x: 3054, y: 1084, text: "A8" },
        { x: 2556, y: 1006, text: sp },
        { x: 2656, y: 1003, text: "AK" },
        { x: 3328, y: 1006, text: sp },
        { x: 3428, y: 1003, text: "J10653" },
        { x: 2556, y: 925, text: ht },
        { x: 2656, y: 922, text: "A107" },
        { x: 3328, y: 925, text: ht },
        { x: 3428, y: 922, text: voidMark },
        { x: 2556, y: 844, text: di },
        { x: 2656, y: 841, text: "KQJ1097" },
        { x: 3328, y: 844, text: di },
        { x: 3428, y: 841, text: "652" },
        { x: 2556, y: 762, text: cl },
        { x: 2656, y: 760, text: "K5" },
        { x: 3328, y: 762, text: cl },
        { x: 3428, y: 760, text: "J10976" },
        { x: 2954, y: 682, text: sp },
        { x: 3054, y: 679, text: "Q87" },
        { x: 2735, y: 634, text: "6" },
        { x: 2954, y: 601, text: ht },
        { x: 3054, y: 598, text: "KJ64" },
        { x: 2634, y: 553, text: "20" },
        { x: 2795, y: 553, text: "2" },
        { x: 2954, y: 520, text: di },
        { x: 3054, y: 517, text: "A8" },
        { x: 2715, y: 472, text: "12" },
        { x: 2954, y: 438, text: cl },
        { x: 3054, y: 436, text: "Q432" },
        { x: 3756, y: 1344, text: "E Deals" },
        { x: 4154, y: 1330, text: sp },
        { x: 4254, y: 1327, text: "K4" },
    ];
}

function findHandRecordPdfPath(filename = "262ROTH5F1.pdf") {
    const here = dirname(fileURLToPath(import.meta.url));
    const adjacent = join(here, "testdata", filename);
    if (existsSync(adjacent)) {
        return adjacent;
    }
    for (const base of [process.env.TEST_SRCDIR, process.env.RUNFILES_DIR]) {
        if (!base) {
            continue;
        }
        for (const sub of [
            `web/tests/testdata/${filename}`,
            `_main/web/tests/testdata/${filename}`,
        ]) {
            const candidate = join(base, sub);
            if (existsSync(candidate)) {
                return candidate;
            }
        }
    }
    return null;
}

/** Minimal coordinate fixture for Madeira/MiBO board 1 (compass-anchored). */
function madeiraBoard1PdfItems() {
    const sp = "\u00aa";
    const ht = "\u00a9";
    const di = "\u00a8";
    const cl = "\u00a7";
    return [
        { x: 1425.5, y: 5663.2, text: "1" },
        { x: 1378.7, y: 5580.4, text: "N / none" },
        { x: 865.1, y: 5413.6, text: "N" },
        { x: 807.5, y: 5334.4, text: "W" },
        { x: 925.1, y: 5334.4, text: "E" },
        { x: 866.3, y: 5255.2, text: "S" },
        { x: 741.5, y: 5752, text: sp },
        { x: 819.5, y: 5752, text: "AJ7" },
        { x: 741.5, y: 5672.8, text: ht },
        { x: 819.5, y: 5672.8, text: "Q103" },
        { x: 741.5, y: 5593.6, text: di },
        { x: 819.5, y: 5593.6, text: "107" },
        { x: 741.5, y: 5514.4, text: cl },
        { x: 819.5, y: 5514.4, text: "QJ1086" },
        { x: 994.7, y: 5435.2, text: sp },
        { x: 1072.7, y: 5435.2, text: "82" },
        { x: 376.7, y: 5435.2, text: sp },
        { x: 454.7, y: 5435.2, text: "10953" },
        { x: 994.7, y: 5356, text: ht },
        { x: 1072.7, y: 5356, text: "9764" },
        { x: 376.7, y: 5356, text: ht },
        { x: 454.7, y: 5356, text: "AJ852" },
        { x: 994.7, y: 5276.8, text: di },
        { x: 1072.7, y: 5276.8, text: "K85" },
        { x: 376.7, y: 5276.8, text: di },
        { x: 454.7, y: 5276.8, text: "A93" },
        { x: 994.7, y: 5197.6, text: cl },
        { x: 1072.7, y: 5197.6, text: "A742" },
        { x: 376.7, y: 5197.6, text: cl },
        { x: 454.7, y: 5197.6, text: "3" },
        { x: 741.5, y: 5118.4, text: sp },
        { x: 819.5, y: 5118.4, text: "KQ64" },
        { x: 741.5, y: 5039.2, text: ht },
        { x: 819.5, y: 5039.2, text: "K" },
        { x: 741.5, y: 4960, text: di },
        { x: 819.5, y: 4960, text: "QJ642" },
        { x: 741.5, y: 4880.8, text: cl },
        { x: 819.5, y: 4880.8, text: "K95" },
    ];
}

/**
 * Seat-label board items as printed by Soloway-style web hand records:
 * a "Board N" heading, full seat names, and Unicode suit glyphs at the
 * seat-label x with the holding just to their right (ten as "10").
 * Coordinates mirror the real sheet (y decreases down the page).
 */
function seatLabelBoardItems(boardNumber, originX, originY, hands, scale = 1) {
    const suits = ["\u2660", "\u2665", "\u2666", "\u2663"];
    const seats = [
        ["north", originX + 109 * scale, originY + 5 * scale],
        ["west", originX, originY - 80 * scale],
        ["east", originX + 261 * scale, originY - 80 * scale],
        ["south", originX + 109 * scale, originY - 160 * scale],
    ];
    const items = [
        { x: originX, y: originY, text: "Board " + boardNumber },
        { x: originX + 257 * scale, y: originY + 3 * scale, text: "North deals" },
        { x: originX, y: originY - 225 * scale, text: "Segment 1" },
    ];
    for (const [seat, x, y] of seats) {
        items.push({
            x: x,
            y: y,
            text: seat.charAt(0).toUpperCase() + seat.slice(1),
        });
        hands[seat].forEach((holding, suitIndex) => {
            const rowY = y - 15 * scale - suitIndex * 16 * scale;
            items.push({ x: x, y: rowY, text: suits[suitIndex] });
            items.push({ x: x + 11 * scale, y: rowY, text: " " + holding });
        });
    }
    return items;
}

test("normalizeBridgeHolding maps 10 to T and void to empty", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(ctx.normalizeBridgeHolding("J10653"), "JT653");
    assert.equal(ctx.normalizeBridgeHolding("10"), "T");
    assert.equal(ctx.normalizeBridgeHolding("A107"), "AT7");
    assert.equal(ctx.normalizeBridgeHolding("KQJ1097"), "KQJT97");
    assert.equal(ctx.normalizeBridgeHolding("\u0097"), "");
    assert.equal(ctx.normalizeBridgeHolding("-"), "");
});

test("parseBridgeComposerBoard extracts board 17 seats", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const hands = ctx.parseBridgeComposerBoard(board17PdfItems(), 17);
    assert.equal(
        JSON.stringify(hands),
        JSON.stringify({
            north: {
                spades: "942",
                hearts: "Q98532",
                diamonds: "43",
                clubs: "A8",
            },
            east: {
                spades: "JT653",
                hearts: "",
                diamonds: "652",
                clubs: "JT976",
            },
            south: {
                spades: "Q87",
                hearts: "KJ64",
                diamonds: "A8",
                clubs: "Q432",
            },
            west: {
                spades: "AK",
                hearts: "AT7",
                diamonds: "KQJT97",
                clubs: "K5",
            },
        })
    );
});

test("parseBridgeComposerBoard rejects unknown board", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.throws(
        () => ctx.parseBridgeComposerBoard(board17PdfItems(), 99),
        /board 99/
    );
});

test("parseAllBridgeComposerBoards returns board 17 from fixture", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const boards = ctx.parseAllBridgeComposerBoards(board17PdfItems());
    assert.equal(boards.length, 1);
    assert.equal(boards[0].boardNumber, "17");
    assert.equal(boards[0].hands.north.spades, "942");
    assert.equal(boards[0].hands.west.diamonds, "KQJT97");
});

test("parseAllBridgeComposerBoards discovers board numbers beside mapped diamond glyphs", () => {
    // When a BridgeComposer font's ToUnicode maps the diamond byte to the
    // real diamond point, board-number discovery must still find the North
    // diamond row (it used to recognize only the WinAnsi glyph).
    const ctx = loadDdsWeb(createMockDocument());
    const items = board17PdfItems().map((item) =>
        item.text === "\u00a8" ? { ...item, text: "\u2666" } : item
    );
    const boards = ctx.parseAllBridgeComposerBoards(items);
    assert.equal(boards.length, 1);
    assert.equal(boards[0].boardNumber, "17");
    assert.equal(boards[0].hands.north.diamonds, "43");
    assert.equal(boards[0].hands.west.diamonds, "KQJT97");
});

test("handsToDottedDeal formats NESW dotted holdings", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const dotted = ctx.handsToDottedDeal({
        north: { spades: "942", hearts: "Q98532", diamonds: "43", clubs: "A8" },
        east: { spades: "JT653", hearts: "", diamonds: "652", clubs: "JT976" },
        south: { spades: "Q87", hearts: "KJ64", diamonds: "A8", clubs: "Q432" },
        west: { spades: "AK", hearts: "AT7", diamonds: "KQJT97", clubs: "K5" },
    });
    // JSON: Node VM arrays are a different realm than the test runner's Array.
    assert.equal(
        JSON.stringify(dotted),
        JSON.stringify([
            "942.Q98532.43.A8",
            "JT653..652.JT976",
            "Q87.KJ64.A8.Q432",
            "AK.AT7.KQJT97.K5",
        ])
    );
});

test("handleDealFileSelected reports when PDF import helper is missing", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    ctx.loadAllBoardsFromHandRecordPdf = undefined;
    await ctx.handleDealFileSelected({
        files: [
            {
                name: "boards.pdf",
                type: "application/pdf",
                arrayBuffer: async () => new ArrayBuffer(8),
            },
        ],
    });
    assert.match(
        document.element("hand-record-status").textContent,
        /dds_web_pdf_import\.js/
    );
    assert.ok(document.element("hand-record-status").classList.contains("error"));
    // Errors still surface in the hand-record area even with no boards.
    assert.equal(document.element("hand-record").hidden, false);
});

test("handleDealFileSelected loads a hand-record PDF through Import deal(s)…", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    // Override after scripts load — pdf_import assigns this global first.
    ctx.loadAllBoardsFromHandRecordPdf = () =>
        Promise.resolve([
            {
                boardNumber: "1",
                hands: {
                    north: {
                        spades: "AJ7",
                        hearts: "QT3",
                        diamonds: "T7",
                        clubs: "QJT86",
                    },
                    east: {
                        spades: "82",
                        hearts: "9764",
                        diamonds: "K85",
                        clubs: "A742",
                    },
                    south: {
                        spades: "KQ64",
                        hearts: "K",
                        diamonds: "QJ642",
                        clubs: "K95",
                    },
                    west: {
                        spades: "T953",
                        hearts: "AJ852",
                        diamonds: "A93",
                        clubs: "3",
                    },
                },
            },
        ]);
    const input = {
        files: [
            {
                name: "s261105m_1.pdf",
                type: "application/pdf",
                arrayBuffer: async () => new ArrayBuffer(8),
                text: async () => {
                    throw new Error("PDF must not be read as text");
                },
            },
        ],
    };
    await ctx.handleDealFileSelected(input);
    assert.equal(document.element("north_spades").value, "AJ7");
    // Single-board imports leave the hand-record chrome hidden.
    assert.equal(document.element("hand-record").hidden, true);
    assert.equal(document.element("hand-record-nav").hidden, true);
    // A trailing solve may paint WASM/Computing status; PDF import itself
    // must not leave a parse error in #result.
    assert.doesNotMatch(
        document.element("result").innerHTML,
        /hand-record|BridgeComposer|compass|Could not read the selected PDF/i
    );
});

test("showHandRecordBoard hides the hand-record area for one board and shows it for multiple", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    const board17 = {
        boardNumber: "17",
        hands: {
            north: {
                spades: "942",
                hearts: "Q98532",
                diamonds: "43",
                clubs: "A8",
            },
            east: {
                spades: "JT653",
                hearts: "",
                diamonds: "652",
                clubs: "JT976",
            },
            south: {
                spades: "Q87",
                hearts: "KJ64",
                diamonds: "A8",
                clubs: "Q432",
            },
            west: {
                spades: "AK",
                hearts: "AT7",
                diamonds: "KQJT97",
                clubs: "K5",
            },
        },
    };
    ctx.handRecordBoards = [board17];
    ctx.showHandRecordBoard(0);
    assert.equal(document.element("hand-record").hidden, true);
    assert.equal(document.element("hand-record-nav").hidden, true);
    assert.equal(document.element("north_spades").value, "942");

    ctx.handRecordBoards = [
        board17,
        {
            boardNumber: "18",
            hands: {
                north: {
                    spades: "AKQ",
                    hearts: "AKQ",
                    diamonds: "AKQ",
                    clubs: "AKQJT",
                },
                east: {
                    spades: "234",
                    hearts: "234",
                    diamonds: "234",
                    clubs: "23456",
                },
                south: {
                    spades: "567",
                    hearts: "567",
                    diamonds: "567",
                    clubs: "789",
                },
                west: {
                    spades: "JT98",
                    hearts: "JT98",
                    diamonds: "JT98",
                    clubs: "",
                },
            },
        },
    ];
    ctx.showHandRecordBoard(0);
    assert.equal(document.element("hand-record").hidden, false);
    assert.equal(document.element("hand-record-nav").hidden, false);
    assert.equal(
        document.element("hand-record-label").textContent,
        "Board 17 of 2"
    );
});

test("showHandRecordBoard fills the diagram and updates nav", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    ctx.handRecordBoards = [
        {
            boardNumber: "17",
            hands: {
                north: {
                    spades: "942",
                    hearts: "Q98532",
                    diamonds: "43",
                    clubs: "A8",
                },
                east: {
                    spades: "JT653",
                    hearts: "",
                    diamonds: "652",
                    clubs: "JT976",
                },
                south: {
                    spades: "Q87",
                    hearts: "KJ64",
                    diamonds: "A8",
                    clubs: "Q432",
                },
                west: {
                    spades: "AK",
                    hearts: "AT7",
                    diamonds: "KQJT97",
                    clubs: "K5",
                },
            },
        },
        {
            boardNumber: "18",
            hands: {
                north: {
                    spades: "AKQ",
                    hearts: "AKQ",
                    diamonds: "AKQ",
                    clubs: "AKQJT",
                },
                east: {
                    spades: "234",
                    hearts: "234",
                    diamonds: "234",
                    clubs: "23456",
                },
                south: {
                    spades: "567",
                    hearts: "567",
                    diamonds: "567",
                    clubs: "789",
                },
                west: {
                    spades: "JT98",
                    hearts: "JT98",
                    diamonds: "JT98",
                    clubs: "",
                },
            },
        },
    ];
    ctx.showHandRecordBoard(0);
    assert.equal(document.element("north_spades").value, "942");
    assert.equal(document.element("hand-record-nav").hidden, false);
    assert.equal(
        document.element("hand-record-label").textContent,
        "Board 17 of 2"
    );
    assert.equal(document.element("hand-record-status").textContent || "", "");
    assert.equal(document.element("hand-record-prev").disabled, true);
    assert.equal(document.element("hand-record-next").disabled, false);

    ctx.handRecordNext();
    assert.equal(document.element("north_spades").value, "AKQ");
    assert.equal(
        document.element("hand-record-label").textContent,
        "Board 18 of 2"
    );
    assert.equal(document.element("hand-record-status").textContent || "", "");
    assert.equal(document.element("hand-record-prev").disabled, false);
    assert.equal(document.element("hand-record-next").disabled, true);

    ctx.handRecordPrev();
    assert.equal(document.element("north_spades").value, "942");
});

test("dealerVulnerabilityForBoard follows the standard 16-board rotation", () => {
    const ctx = loadDdsWeb(createMockDocument());
    // Duplicate-bridge rotation: dealer cycles N, E, S, W and the
    // vulnerability repeats every 16 boards.
    const expected = [
        ["North", "None"], ["East", "N-S"], ["South", "E-W"], ["West", "Both"],
        ["North", "N-S"], ["East", "E-W"], ["South", "Both"], ["West", "None"],
        ["North", "E-W"], ["East", "Both"], ["South", "None"], ["West", "N-S"],
        ["North", "Both"], ["East", "None"], ["South", "N-S"], ["West", "E-W"],
    ];
    expected.forEach(([dealer, vulnerability], index) => {
        const info = ctx.dealerVulnerabilityForBoard(String(index + 1));
        assert.equal(info.dealer, dealer, "board " + (index + 1) + " dealer");
        assert.equal(
            info.vulnerability,
            vulnerability,
            "board " + (index + 1) + " vulnerability"
        );
    });
    // The cycle wraps: board 17 matches board 1, board 32 matches board 16.
    assert.equal(ctx.dealerVulnerabilityForBoard("17").dealer, "North");
    assert.equal(ctx.dealerVulnerabilityForBoard("17").vulnerability, "None");
    assert.equal(ctx.dealerVulnerabilityForBoard("32").dealer, "West");
    assert.equal(ctx.dealerVulnerabilityForBoard("32").vulnerability, "E-W");
    // No presumption is possible without a positive integer board number.
    assert.equal(ctx.dealerVulnerabilityForBoard("0"), null);
    assert.equal(ctx.dealerVulnerabilityForBoard("-3"), null);
    assert.equal(ctx.dealerVulnerabilityForBoard("abc"), null);
    assert.equal(ctx.dealerVulnerabilityForBoard(""), null);
    assert.equal(ctx.dealerVulnerabilityForBoard(null), null);
});

test("showHandRecordBoard shows presumed dealer and vulnerability", () => {
    // Hand-record boards (PDF or multi-deal PBN) carry only a board
    // number; dealer/vulnerability follow the usual rotation.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    const hand = {
        spades: "AKQ",
        hearts: "AKQ",
        diamonds: "AKQ",
        clubs: "AKQJT",
    };
    ctx.handRecordBoards = [
        {
            boardNumber: "17",
            boardNumberKnown: true,
            hands: { north: hand, east: hand, south: hand, west: hand },
        },
        {
            boardNumber: "18",
            boardNumberKnown: true,
            hands: { north: hand, east: hand, south: hand, west: hand },
        },
    ];

    ctx.showHandRecordBoard(0);

    assert.equal(document.element("board-info").hidden, false);
    assert.equal(
        document.element("board-info").textContent,
        "Dealer: North\nVul: None"
    );

    ctx.handRecordNext();

    assert.equal(
        document.element("board-info").textContent,
        "Dealer: East\nVul: N-S"
    );
});

test("importDealFromText shows dealer and vulnerability for one PBN deal", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    const text = [
        `[Board "7"]`,
        `[Deal "${LIST1_PBN}"]`,
    ].join("\n");

    const err = ctx.importDealFromText(text);

    assert.equal(err, "");
    assert.equal(document.element("board-info").hidden, false);
    assert.equal(
        document.element("board-info").textContent,
        "Dealer: South\nVul: Both"
    );
});

test("importDealFromText prefers explicit Dealer and Vulnerable over board rotation", () => {
    // Board 7 would presume South/Both; the file's own tags win.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    const text = [
        `[Board "7"]`,
        `[Dealer "W"]`,
        `[Vulnerable "None"]`,
        `[Deal "${LIST1_PBN}"]`,
    ].join("\n");

    const err = ctx.importDealFromText(text);

    assert.equal(err, "");
    assert.equal(document.element("board-info").hidden, false);
    assert.equal(
        document.element("board-info").textContent,
        "Dealer: West\nVul: None"
    );
});

test("importDealFromText hides dealer and vulnerability when board number is unknown", () => {
    // A bare Deal (or sol/LIN) gets a navigation index of "1", which must
    // not be treated as board 1 (North/None).
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });

    const err = ctx.importDealFromText(`[Deal "${LIST1_PBN}"]`);

    assert.equal(err, "");
    assert.equal(document.element("north_spades").value, "Q87");
    assert.equal(document.element("board-info").hidden, true);
    assert.equal(document.element("board-info").textContent, "");
});

test("rotateClockwise clears dealer and vulnerability labels", () => {
    // After a clockwise seat rotation the imported dealer no longer matches
    // the seat that holds those cards; hide the corner rather than lie.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    const err = ctx.importDealFromText(
        [`[Board "7"]`, `[Deal "${LIST1_PBN}"]`].join("\n")
    );
    assert.equal(err, "");
    assert.equal(document.element("board-info").hidden, false);

    ctx.rotateClockwise();

    assert.equal(document.element("board-info").hidden, true);
    assert.equal(document.element("board-info").textContent, "");
});

test("rotateClockwise clears shareVulnerability from a prior hash vul", () => {
    // Opening with vul=N-S then rotating must not keep that partnership
    // label on the diagram or in the rewritten share URL.
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.setShareVulnerability("N-S");
    ctx.writeUrl();
    assert.equal(shareParamsFromHash(ctx.location.hash).get("vul"), "N-S");
    assert.match(documentBoardInfo(ctx), /Vul:\s*N-S/);

    ctx.rotateClockwise();

    assert.equal(ctx.getShareVulnerability(), "None");
    assert.equal(ctx.getEffectiveVulnerability(), "None");
    assert.doesNotMatch(documentBoardInfo(ctx), /Vul:/);
    ctx.writeUrl();
    assert.equal(shareParamsFromHash(ctx.location.hash).has("vul"), false);
});

test("importDealFromText does not presume dealer/vul from untitled multi-deal indices", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    const text = [
        `[Deal "${LIST1_PBN}"]`,
        `[Deal "${EVERYONE_3N_PBN}"]`,
    ].join("\n");

    const err = ctx.importDealFromText(text);

    assert.equal(err, "");
    assert.equal(document.element("hand-record-nav").hidden, false);
    assert.equal(document.element("board-info").hidden, true);
    ctx.handRecordNext();
    assert.equal(document.element("board-info").hidden, true);
});

test("clearHandRecordSession hides the board info", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    const hand = {
        spades: "AKQ",
        hearts: "AKQ",
        diamonds: "AKQ",
        clubs: "AKQJT",
    };
    ctx.handRecordBoards = [
        {
            boardNumber: "1",
            boardNumberKnown: true,
            hands: { north: hand, east: hand, south: hand, west: hand },
        },
        {
            boardNumber: "2",
            boardNumberKnown: true,
            hands: { north: hand, east: hand, south: hand, west: hand },
        },
    ];
    ctx.showHandRecordBoard(0);
    assert.equal(document.element("board-info").hidden, false);

    ctx.clearHandRecordSession();

    assert.equal(document.element("board-info").hidden, true);
    assert.equal(document.element("board-info").textContent, "");
});

test("extractPdfTextItems + parseBridgeComposerBoard loads board 17 from ACBL PDF", async () => {
    const pdfPath = findHandRecordPdfPath();
    if (!pdfPath) {
        return;
    }
    const { inflateSync } = await import("node:zlib");
    const document = createMockDocument();
    document.__ddsInflateZlib = (bytes) =>
        new Uint8Array(inflateSync(Buffer.from(bytes)));
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const items = await ctx.extractPdfTextItems(bytes);
    const hands = ctx.parseBridgeComposerBoard(items, 17);
    assert.equal(hands.north.spades, "942");
    assert.equal(hands.east.hearts, "");
    assert.equal(hands.west.diamonds, "KQJT97");
    assert.equal(hands.south.spades, "Q87");
});

test("loadAllBoardsFromHandRecordPdf returns multiple boards", async () => {
    const pdfPath = findHandRecordPdfPath();
    if (!pdfPath) {
        return;
    }
    const { inflateSync } = await import("node:zlib");
    const document = createMockDocument();
    document.__ddsInflateZlib = (bytes) =>
        new Uint8Array(inflateSync(Buffer.from(bytes)));
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const boards = await ctx.loadAllBoardsFromHandRecordPdf(bytes);
    assert.ok(boards.length >= 2);
    const board17 = boards.find((board) => board.boardNumber === "17");
    assert.ok(board17);
    assert.equal(board17.hands.north.spades, "942");
    // Sorted ascending by board number.
    for (let i = 1; i < boards.length; i++) {
        assert.ok(
            Number(boards[i - 1].boardNumber) < Number(boards[i].boardNumber)
        );
    }
});

test("hand-record-nav[hidden] overrides author display:inline-flex", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    assert.match(css, /#hand-record-nav\[hidden\]\s*\{[^}]*display:\s*none/s);
});

test("loadAllBoardsFromHandRecordPdf returns all 36 ACBL boards", async () => {
    // Multi-page BridgeComposer sheets reuse absolute Td coordinates per page.
    // Merging streams without a page offset used to drop/collide boards so only
    // a mid-range subset (e.g. 10–15) survived.
    const pdfPath = findHandRecordPdfPath("262ROTH5F1.pdf");
    if (!pdfPath) {
        return;
    }
    const { inflateSync } = await import("node:zlib");
    const document = createMockDocument();
    document.__ddsInflateZlib = (bytes) =>
        new Uint8Array(inflateSync(Buffer.from(bytes)));
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const boards = await ctx.loadAllBoardsFromHandRecordPdf(bytes);

    assert.equal(boards.length, 36);
    // Spread into this realm — vm sandbox arrays confuse assert.deepEqual.
    assert.deepEqual(
        [...boards.map((board) => board.boardNumber)],
        Array.from({ length: 36 }, (_, i) => String(i + 1))
    );
    assert.equal(boards[0].hands.north.spades, "K75");
    assert.equal(boards[1].hands.north.spades, "T2");
    assert.equal(boards[16].hands.north.spades, "942");
    assert.equal(boards[35].hands.south.spades, "AKQJT");
});

test("extractPdfTextItems rejects trailing junk like browser DecompressionStream", async () => {
    const pdfPath = findHandRecordPdfPath();
    if (!pdfPath) {
        return;
    }
    const { inflateSync } = await import("node:zlib");
    const document = createMockDocument();
    document.__ddsInflateZlib = (bytes) => {
        if (
            bytes.length > 0
            && (bytes[bytes.length - 1] === 0x0a
                || bytes[bytes.length - 1] === 0x0d
                || bytes[bytes.length - 1] === 0x20)
        ) {
            throw new Error(
                "Trailing junk found after the end of the compressed stream"
            );
        }
        return new Uint8Array(inflateSync(Buffer.from(bytes)));
    };
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const items = await ctx.extractPdfTextItems(bytes);
    const hands = ctx.parseBridgeComposerBoard(items, 17);
    assert.equal(hands.north.spades, "942");
    assert.equal(hands.south.spades, "Q87");
});

test("parseAllCompassHandRecordBoards extracts Madeira board 1 seats", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const boards = ctx.parseAllCompassHandRecordBoards(madeiraBoard1PdfItems());
    assert.equal(boards.length, 1);
    assert.equal(boards[0].boardNumber, "1");
    assert.equal(
        JSON.stringify(boards[0].hands),
        JSON.stringify({
            north: {
                spades: "AJ7",
                hearts: "QT3",
                diamonds: "T7",
                clubs: "QJT86",
            },
            east: {
                spades: "82",
                hearts: "9764",
                diamonds: "K85",
                clubs: "A742",
            },
            south: {
                spades: "KQ64",
                hearts: "K",
                diamonds: "QJ642",
                clubs: "K95",
            },
            west: {
                spades: "T953",
                hearts: "AJ852",
                diamonds: "A93",
                clubs: "3",
            },
        })
    );
});

test("loadAllBoardsFromHandRecordPdf loads Madeira MiBO PDF", async () => {
    const pdfPath = findHandRecordPdfPath("s261105m_1.pdf");
    if (!pdfPath) {
        return;
    }
    const { inflateSync } = await import("node:zlib");
    const document = createMockDocument();
    document.__ddsInflateZlib = (bytes) =>
        new Uint8Array(inflateSync(Buffer.from(bytes)));
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const boards = await ctx.loadAllBoardsFromHandRecordPdf(bytes);
    assert.equal(boards.length, 26);
    assert.equal(boards[0].boardNumber, "1");
    assert.equal(boards[0].hands.north.spades, "AJ7");
    assert.equal(boards[0].hands.west.spades, "T953");
    assert.equal(boards[0].hands.east.clubs, "A742");
    assert.equal(boards[0].hands.south.hearts, "K");
    assert.equal(boards[25].boardNumber, "26");
});

test("loadAllBoardsFromHandRecordPdf loads larger-scale Madeira teams PDF", async () => {
    // Swiss Teams sheets use the same compass layout at ~1.7× the pair scale.
    // This fixture stacks several rounds; board numbers 17–24 appear twice, so
    // unique parsed boards are 1–24 (first occurrence kept).
    const pdfPath = findHandRecordPdfPath("madeira_teams_saturday.pdf");
    if (!pdfPath) {
        return;
    }
    const { inflateSync } = await import("node:zlib");
    const document = createMockDocument();
    document.__ddsInflateZlib = (bytes) =>
        new Uint8Array(inflateSync(Buffer.from(bytes)));
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const boards = await ctx.loadAllBoardsFromHandRecordPdf(bytes);

    assert.equal(boards.length, 24);
    assert.equal(boards[0].boardNumber, "1");
    const board17 = boards.find((board) => board.boardNumber === "17");
    assert.ok(board17);
    assert.equal(board17.hands.north.spades, "8");
    assert.equal(board17.hands.north.hearts, "AKT82");
    assert.equal(board17.hands.north.diamonds, "K63");
    assert.equal(board17.hands.north.clubs, "KT64");
    assert.equal(board17.hands.west.spades, "KQT962");
    assert.equal(board17.hands.west.hearts, "Q53");
    assert.equal(board17.hands.west.diamonds, "A");
    assert.equal(board17.hands.west.clubs, "A82");
    assert.equal(board17.hands.east.spades, "AJ5");
    assert.equal(board17.hands.east.hearts, "9764");
    assert.equal(board17.hands.east.diamonds, "9854");
    assert.equal(board17.hands.east.clubs, "Q7");
    assert.equal(board17.hands.south.spades, "743");
    assert.equal(board17.hands.south.hearts, "J");
    assert.equal(board17.hands.south.diamonds, "QJT72");
    assert.equal(board17.hands.south.clubs, "J953");
    assert.equal(boards[23].boardNumber, "24");
});

test("extractPdfTextItems decodes hex Tj via ToUnicode CMap", async () => {
    // Some host "unavailable" / placeholder PDFs emit <hhhh> Tj with a
    // ToUnicode CMap instead of WinAnsi literal strings.
    const pdfPath = findHandRecordPdfPath("s261108s_3.pdf");
    if (!pdfPath) {
        return;
    }
    const { inflateSync } = await import("node:zlib");
    const document = createMockDocument();
    document.__ddsInflateZlib = (bytes) =>
        new Uint8Array(inflateSync(Buffer.from(bytes)));
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const items = await ctx.extractPdfTextItems(bytes);
    const joined = items.map((item) => item.text).join("");
    assert.match(joined, /página ou ficheiro/i);
    assert.match(joined, /ainda não está disponível/i);
});

test("parsePdfToUnicodeCMap skips hostile oversized bfrange endpoints", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const started = Date.now();
    const parsed = ctx.parsePdfToUnicodeCMap(`
begincmap
1 beginbfrange
<0000> <20000000000000> <0041>
endbfrange
1 beginbfrange
<0041> <0043> <0061>
endbfrange
endcmap
`);
    assert.ok(Date.now() - started < 1000, "bfrange expand must not hang");
    assert.equal(parsed.map[0x41], 0x61);
    assert.equal(parsed.map[0x42], 0x62);
    assert.equal(parsed.map[0x43], 0x63);
    assert.equal(parsed.map[0], undefined);
});

test("pdfHexToCodePoints respects one-byte and two-byte widths", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    // Copy out of the VM realm before deepEqual (Node rejects cross-realm arrays).
    assert.deepEqual(Array.from(ctx.pdfHexToCodePoints("41", 1)), [0x41]);
    assert.deepEqual(Array.from(ctx.pdfHexToCodePoints("4142", 1)), [0x41, 0x42]);
    assert.deepEqual(Array.from(ctx.pdfHexToCodePoints("0041", 2)), [0x41]);
    assert.deepEqual(
        Array.from(ctx.pdfHexToCodePoints("00410042", 2)),
        [0x41, 0x42]
    );
});

test("pdfLatin1 decodes high bytes as Latin-1 code points", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array([0x41, 0xc3, 0xa9, 0xff]);
    assert.equal(ctx.pdfLatin1(bytes), "A\u00c3\u00a9\u00ff");
});

test("extractPdfTextItemsFromContent keeps literal angle brackets out of hex path", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const content = Buffer.from("BT\n(<0041>) Tj\n(A < B) Tj\nET\n", "latin1");
    const items = ctx.extractPdfTextItemsFromContent(
        new Uint8Array(content),
        { map: Object.create(null), codeByteWidth: 2 }
    );
    assert.equal(
        Array.from(items, (item) => item.text).join("\n"),
        "<0041>\nA < B"
    );
});

test("extractPdfTextItemsFromContent uses the active Tf ToUnicode map", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const byFont = {
        F1: { map: { 1: "N".charCodeAt(0) }, codeByteWidth: 2 },
        F2: { map: { 1: "K".charCodeAt(0) }, codeByteWidth: 2 },
    };
    const content = Buffer.from(
        "BT\n/F1 12 Tf\n<0001> Tj\n/F2 12 Tf\n<0001> Tj\nET\n",
        "latin1"
    );
    const items = ctx.extractPdfTextItemsFromContent(
        new Uint8Array(content),
        byFont
    );
    assert.equal(Array.from(items, (item) => item.text).join(""), "NK");
});

test("pdfCollectContentFontToUnicodeMaps handles reordered page keys and separate Resources", () => {
    // Contents / Resources may appear before /Type /Page; Resources may be a
    // separate object. The collector must use the full page dictionary.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const pdf = `
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Contents 5 0 R /Resources 4 0 R /Type /Page /Parent 2 0 R >>
endobj
4 0 obj
<< /Font << /F9 6 0 R >> >>
endobj
6 0 obj
<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 7 0 R >>
endobj
`;
    const cmapBytes = new TextEncoder().encode(`
begincmap
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
1 beginbfchar
<0001> <0041>
endbfchar
endcmap
`);
    const maps = ctx.pdfCollectContentFontToUnicodeMaps(
        new TextEncoder().encode(pdf),
        [{ objNum: 7, data: cmapBytes }]
    );
    assert.ok(maps[5], "content stream 5 must be bound to the page");
    assert.equal(maps[5].F9.map[1], 0x41);
});

test("loadAllBoardsFromHandRecordPdf rejects placeholder PDFs clearly", async () => {
    const pdfPath = findHandRecordPdfPath("s261108s_3.pdf");
    if (!pdfPath) {
        return;
    }
    const { inflateSync } = await import("node:zlib");
    const document = createMockDocument();
    document.__ddsInflateZlib = (bytes) =>
        new Uint8Array(inflateSync(Buffer.from(bytes)));
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array(readFileSync(pdfPath));
    await assert.rejects(
        () => ctx.loadAllBoardsFromHandRecordPdf(bytes),
        /could not import this PDF: no hand-record board diagrams found/i
    );
});

test("loadAllBoardsFromHandRecordPdf loads Deep Finesse regional PDF", async () => {
    // Deep Finesse sheets use "N Deals" like BridgeComposer but print holdings
    // as spaced ranks (and ----- for void) without suit-glyph prefixes.
    const pdfPath = findHandRecordPdfPath("2611126-11061430.pdf");
    if (!pdfPath) {
        return;
    }
    const { inflateSync } = await import("node:zlib");
    const document = createMockDocument();
    document.__ddsInflateZlib = (bytes) =>
        new Uint8Array(inflateSync(Buffer.from(bytes)));
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const boards = await ctx.loadAllBoardsFromHandRecordPdf(bytes);

    assert.equal(boards.length, 36);
    assert.deepEqual(
        [...boards.map((board) => board.boardNumber)],
        Array.from({ length: 36 }, (_, i) => String(i + 1))
    );
    assert.equal(boards[0].hands.north.spades, "6");
    assert.equal(boards[0].hands.north.hearts, "987");
    assert.equal(boards[0].hands.north.diamonds, "Q8");
    assert.equal(boards[0].hands.north.clubs, "AKQ9854");
    assert.equal(boards[0].hands.west.spades, "T984");
    assert.equal(boards[0].hands.west.hearts, "");
    assert.equal(boards[0].hands.west.diamonds, "K75432");
    assert.equal(boards[0].hands.west.clubs, "T32");
    assert.equal(boards[0].hands.east.spades, "KQ3");
    assert.equal(boards[0].hands.east.hearts, "AJ6543");
    assert.equal(boards[0].hands.east.diamonds, "AT96");
    assert.equal(boards[0].hands.east.clubs, "");
    assert.equal(boards[0].hands.south.spades, "AJ752");
    assert.equal(boards[0].hands.south.hearts, "KQT2");
    assert.equal(boards[0].hands.south.diamonds, "J");
    assert.equal(boards[0].hands.south.clubs, "J76");
});

// ---------------------------------------------------------------------------
// Shareable URL hash (macroxue-style): encode / checksum / load / write
// ---------------------------------------------------------------------------

/** DDS res_table order: strains S,H,D,C,N × seats N,E,S,W for part_score. */
const PART_SCORE_DD_TRICKS = [
    8, 5, 7, 5, 6, 6, 6, 7, 7, 6, 7, 6, 9, 4, 8, 4, 7, 6, 6, 6,
];
const PART_SCORE_DD_HEX = "85756667767694847666";

function flushTimers(ctx, ms = 1000) {
    // Advance fake time by running pending timers; Node setTimeout is real.
    // Share-URL debounce uses the sandbox setTimeout; tests pass a 0ms debounce
    // via setShareUrlDebounceMs(0) when they want immediate writes.
    if (typeof ctx.setShareUrlDebounceMs === "function") {
        ctx.setShareUrlDebounceMs(0);
    }
}

function shareParamsFromHash(hash) {
    return new URLSearchParams(String(hash || "").replace(/^#/, ""));
}

test("encodeDd / decodeDd round-trip PART_SCORE_TABLE in S,H,D,C,N × N,E,S,W order", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(typeof ctx.encodeDd, "function");
    assert.equal(typeof ctx.decodeDd, "function");
    assert.equal(ctx.encodeDd(PART_SCORE_DD_TRICKS), PART_SCORE_DD_HEX);
    // Array.from: decodeDd runs in the VM realm; deepEqual rejects cross-realm arrays.
    assert.deepEqual(
        Array.from(ctx.decodeDd(PART_SCORE_DD_HEX, 13)),
        PART_SCORE_DD_TRICKS
    );
});

test("decodeDd rejects wrong length, non-hex, and too many tricks", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(ctx.decodeDd("8575", 13), null);
    assert.equal(ctx.decodeDd("8575666776769484766z", 13), null);
    assert.equal(ctx.decodeDd(PART_SCORE_DD_HEX, 6), null);
    assert.deepEqual(
        Array.from(ctx.decodeDd("dddddddddddddddddddd", 13)),
        Array(20).fill(13)
    );
});

test("urlChecksum ignores sum and survives re-encoding of : and spaces", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.equal(typeof ctx.urlChecksum, "function");
    const sum = (query) => ctx.urlChecksum(new URLSearchParams(query));
    assert.equal(sum("deal=N%3AAK..&vul=N-S"), sum("deal=N:AK..&vul=N-S&sum=whatever"));
    assert.equal(sum("deal=N:AK..+Q"), sum("deal=N:AK..%20Q"));
    assert.notEqual(sum("deal=N:AK.."), sum("deal=N:AQ.."));
    assert.match(sum("deal=x"), /^[0-9a-z]{1,7}$/);
});

test("writeUrl emits deal, vul, dd, play, cards, sum in that order", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.setShareVulnerability("N-S");
    ctx.lastDdTablePbn = PART_SCORE_PBN;
    ctx.lastDdTableTricks = PART_SCORE_DD_TRICKS.slice();
    assert.equal(ctx.startPlay("north", "D", 7), true);
    ctx.appendPlay(ctx.playState, "east", "H2", false);
    ctx.writeUrl();

    const params = shareParamsFromHash(ctx.location.hash);
    assert.deepEqual(
        [...params.keys()],
        ["deal", "vul", "dd", "play", "cards", "sum"]
    );
    assert.equal(params.get("deal"), PART_SCORE_PBN);
    assert.equal(params.get("vul"), "N-S");
    assert.equal(params.get("dd"), PART_SCORE_DD_HEX);
    assert.equal(params.get("play"), "DN");
    assert.equal(params.get("cards"), "H2");
    assert.equal(params.get("sum"), ctx.urlChecksum(params));
});

test("writeUrl omits vul when None and omits dd when it is for another deal", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.setShareVulnerability("None");
    ctx.lastDdTablePbn = "N:.... .... .... ....";
    ctx.lastDdTableTricks = PART_SCORE_DD_TRICKS.slice();
    ctx.writeUrl();
    const params = shareParamsFromHash(ctx.location.hash);
    assert.equal(params.get("deal"), PART_SCORE_PBN);
    assert.equal(params.has("vul"), false);
    assert.equal(params.has("dd"), false);
    assert.equal(params.get("sum"), ctx.urlChecksum(params));
});

test("writeUrl clears the hash when the deal is incomplete", () => {
    const document = createMockDocument(THREE_HANDS_PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.location.hash = "#deal=stale";
    ctx.writeUrl();
    assert.equal(ctx.location.hash, "");
});

test("loadFromUrl fills the diagram and vulnerability from a deal-only link", () => {
    const ctx = loadDdsWeb(createMockDocument());
    flushTimers(ctx);
    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("vul", "E-W");
    params.set("sum", ctx.urlChecksum(params));
    ctx.loadFromUrl("#" + params.toString());

    assert.equal(ctx.handsToPbn(ctx.collectHands()), PART_SCORE_PBN);
    assert.equal(ctx.getShareVulnerability(), "E-W");
    assert.match(documentBoardInfo(ctx), /Vul:\s*E-W/);
    assert.equal(ctx.document.element("result").innerHTML, "Loaded deal from link.");
});

function documentBoardInfo(ctx) {
    const el = ctx.document.getElementById("board-info");
    return el ? String(el.textContent || "") : "";
}

test("loadFromUrl paints the DD table and resumes play from play+cards", () => {
    const ctx = loadDdsWeb(createMockDocument());
    flushTimers(ctx);
    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("dd", PART_SCORE_DD_HEX);
    params.set("play", "DN");
    params.set("cards", "H2");
    params.set("sum", ctx.urlChecksum(params));
    ctx.loadFromUrl("#" + params.toString());

    assert.equal(ctx.handsToPbn(ctx.collectHands()), PART_SCORE_PBN);
    assert.equal(ctx.lastDdTablePbn, PART_SCORE_PBN);
    assert.deepEqual(
        Array.from(ctx.lastDdTableTricks),
        PART_SCORE_DD_TRICKS
    );
    // Table cell North / diamonds (row 1, col 2) is strain D seat N = index 8 → 7.
    assert.equal(ctx.document.getElementById("result-table").rows[1].cells[2].innerHTML, "7");
    assert.ok(ctx.playState);
    assert.equal(ctx.playState.declarer, "north");
    assert.equal(ctx.playState.denomination, "D");
    assert.equal(ctx.playState.history.map((p) => p.key).join(""), "H2");
});

test("loadFromUrl rejects damaged links and leaves the page unchanged", () => {
    const document = createMockDocument(THREE_HANDS_PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    const good = new URLSearchParams();
    good.set("deal", PART_SCORE_PBN);
    good.set("vul", "N-S");
    good.set("dd", PART_SCORE_DD_HEX);
    good.set("sum", ctx.urlChecksum(good));
    const goodHash = "#" + good.toString();
    const damaged = [
        goodHash.replace("AK976", "AK975"),
        goodHash.replace(/&dd=[0-9a-f]+/, ""),
        goodHash.replace(/&sum=[0-9a-z]+$/i, ""),
    ];
    for (const hash of damaged) {
        const before = ctx.handsToPbn(ctx.collectHands());
        ctx.loadFromUrl(hash);
        assert.equal(
            ctx.document.element("result").innerHTML,
            "This link is damaged or incomplete."
        );
        assert.equal(ctx.handsToPbn(ctx.collectHands()), before);
    }
});

test("pageLoad with a hash fills the diagram from the share link", () => {
    const params = new URLSearchParams();
    // Checksum must be computed with the same algorithm; bootstrap a helper ctx.
    const helper = loadDdsWeb(createMockDocument());
    params.set("deal", PART_SCORE_PBN);
    params.set("vul", "Both");
    params.set("sum", helper.urlChecksum(params));

    const document = createMockDocument();
    const ctx = loadDdsWeb(document, {
        location: { hash: "#" + params.toString() },
    });
    ctx.pageLoad();
    assert.equal(ctx.handsToPbn(ctx.collectHands()), PART_SCORE_PBN);
    assert.equal(ctx.getShareVulnerability(), "Both");
});

test("hash vul wins over board-presumed vulnerability in board-info", () => {
    const ctx = loadDdsWeb(createMockDocument(PART_SCORE_PBN));
    // Board 1 presumes vul None; an explicit hash/share vul must win.
    if (typeof ctx.updateBoardInfo === "function") {
        ctx.updateBoardInfo({ boardNumber: "1", boardNumberKnown: true });
    }
    ctx.setShareVulnerability("Both");
    assert.equal(ctx.getShareVulnerability(), "Both");
    assert.match(documentBoardInfo(ctx), /Vul:\s*Both/);
});

test("updateUrl is debounced and skipped before shareUrlLoaded", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const timers = [];
    const ctx = loadDdsWeb(document, {
        setTimeout(fn, ms) {
            const id = timers.length + 1;
            timers.push({ id, fn, ms });
            return id;
        },
        clearTimeout(id) {
            const idx = timers.findIndex((t) => t.id === id);
            if (idx >= 0) {
                timers.splice(idx, 1);
            }
        },
    });
    ctx.setShareUrlDebounceMs(200);
    ctx.updateUrl();
    assert.equal(ctx.replaceStateCalls.length, 0);
    assert.equal(timers.length, 0, "no timer before shareUrlLoaded");

    ctx.shareUrlLoaded = true;
    ctx.updateUrl();
    ctx.updateUrl();
    assert.equal(timers.length, 1);
    assert.equal(ctx.replaceStateCalls.length, 0);
    timers[0].fn();
    assert.equal(ctx.replaceStateCalls.length, 1);
    assert.match(ctx.location.hash, /deal=/);
});

test("paintDdTableFromTricks shows leader-side tricks for a partial deal", () => {
    // Raw DDS snapshot stays declarer-side; cells must match refreshDdTable.
    const document = createMockDocument(THREE_HANDS_PART_SCORE_PBN);
    // Give each hand 5 cards so the deal is a valid partial (equal lengths).
    document.setValue("north_spades", "AKQJT");
    document.setValue("east_hearts", "AKQJT");
    document.setValue("south_diamonds", "AKQJT");
    document.setValue("west_clubs", "AKQJT");
    for (const direction of DIRECTIONS) {
        for (const suit of SUITS) {
            const id = `${direction}_${suit}`;
            if (!["north_spades", "east_hearts", "south_diamonds", "west_clubs"].includes(id)) {
                document.setValue(id, "");
            }
        }
    }
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    // Strain S declarer tricks N,E,S,W = 4,2,3,2 → North-on-lead display = 5-2 = 3.
    const tricks = [
        4, 2, 3, 2, // S
        0, 0, 0, 0, // H
        0, 0, 0, 0, // D
        0, 0, 0, 0, // C
        0, 0, 0, 0, // N
    ];
    assert.equal(ctx.dealIsPartial(ctx.collectHands()), true);
    ctx.paintDdTableFromTricks(tricks);
    assert.equal(
        document.getElementById("result-table").rows[1].cells[4].innerHTML,
        "3"
    );
});

test("loadFromUrl partial play uses leadSeat and leader-side target", () => {
    const document = createMockDocument();
    document.setValue("north_spades", "AKQJT");
    document.setValue("east_hearts", "AKQJT");
    document.setValue("south_diamonds", "AKQJT");
    document.setValue("west_clubs", "AKQJT");
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    const deal = ctx.handsToPbn(ctx.collectHands());
    const tricks = [
        4, 2, 3, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ];
    const params = new URLSearchParams();
    params.set("deal", deal);
    params.set("dd", ctx.encodeDd(tricks));
    params.set("play", "SN"); // North on lead in spades
    params.set("sum", ctx.urlChecksum(params));
    ctx.loadFromUrl("#" + params.toString());

    assert.equal(ctx.playState.leadSeat, "north");
    assert.equal(ctx.playState.targetTricks, 3); // leader-side, not raw 4
    assert.equal(ctx.playState.absoluteSideTricks, true);
});

test("loadFromUrl disables autoPlay when restoring a play position", () => {
    const ctx = loadDdsWeb(createMockDocument());
    flushTimers(ctx);
    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("dd", PART_SCORE_DD_HEX);
    params.set("play", "DN");
    params.set("cards", "H2");
    params.set("sum", ctx.urlChecksum(params));
    ctx.loadFromUrl("#" + params.toString());
    assert.equal(ctx.playState.autoPlay, false);

    // Empty cards (Undo-to-start position) must also keep autoplay off.
    const opening = new URLSearchParams();
    opening.set("deal", PART_SCORE_PBN);
    opening.set("dd", PART_SCORE_DD_HEX);
    opening.set("play", "DN");
    opening.set("sum", ctx.urlChecksum(opening));
    ctx.loadFromUrl("#" + opening.toString());
    assert.equal(ctx.playState.autoPlay, false);
});

test("loadFromUrl restores selected contract cell and status for play links", () => {
    const ctx = loadDdsWeb(createMockDocument());
    flushTimers(ctx);
    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("dd", PART_SCORE_DD_HEX);
    params.set("play", "DN");
    params.set("cards", "H2");
    params.set("sum", ctx.urlChecksum(params));
    ctx.loadFromUrl("#" + params.toString());

    // Property checks: selectedContractState is a VM-realm object.
    assert.equal(ctx.selectedContractState.direction, "north");
    assert.equal(ctx.selectedContractState.denomination, "D");
    const cell = ctx.document.getElementById("result-table").rows[1].cells[2];
    assert.equal(cell.classList.contains("result-cell-selected"), true);
    assert.equal(ctx.document.element("contract-status").hidden, false);
});

test("flushDeferredShareUrl runs after scheduleDealSolve reaches idle", async () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.installShareUrlHandlers();

    const next = new URLSearchParams();
    next.set("deal", PART_SCORE_PBN);
    next.set("vul", "Both");
    next.set("sum", ctx.urlChecksum(next));
    const nextHash = "#" + next.toString();

    // Simulate hashchange while a solve worker is queued.
    ctx.dealSolveQueued = true;
    ctx.location.hash = nextHash;
    ctx.dispatchWindowEvent("hashchange");
    assert.equal(ctx.getShareVulnerability(), "None");

    // Idle transition (as scheduleDealSolve finally does).
    ctx.dealSolveQueued = false;
    ctx.dealSolvePending = false;
    ctx.flushDeferredShareUrl();
    assert.equal(ctx.getShareVulnerability(), "Both");
});

test("fillFormWithTestData resets share vulnerability from a prior link", () => {
    const ctx = loadDdsWeb(createMockDocument());
    flushTimers(ctx);
    ctx.setShareVulnerability("Both");
    ctx.fillFormWithTestData(neswFromPbn(PART_SCORE_PBN));
    assert.equal(ctx.getShareVulnerability(), "None");
});

test("showHandRecordBoard shows presumed vul for a known Board tag", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    // Board 2 → N-S in the standard cycle.
    ctx.handRecordBoards = [{
        boardNumber: "2",
        boardNumberKnown: true,
        hands: dottedDealToSuitHandsFromPbn(ctx, PART_SCORE_PBN),
    }];
    ctx.showHandRecordBoard(0);
    assert.match(documentBoardInfo(ctx), /Dealer:\s*East/);
    assert.match(documentBoardInfo(ctx), /Vul:\s*N-S/);
});

function dottedDealToSuitHandsFromPbn(ctx, pbn) {
    const deal = ctx.parseFirstDealFromText(`[Deal "${pbn}"]`);
    return ctx.dottedDealToSuitHands
        ? ctx.dottedDealToSuitHands(deal)
        : {
            north: Object.fromEntries(["spades","hearts","diamonds","clubs"].map((s,i) => [s, deal.north.split(".")[i] || ""])),
            east: Object.fromEntries(["spades","hearts","diamonds","clubs"].map((s,i) => [s, deal.east.split(".")[i] || ""])),
            south: Object.fromEntries(["spades","hearts","diamonds","clubs"].map((s,i) => [s, deal.south.split(".")[i] || ""])),
            west: Object.fromEntries(["spades","hearts","diamonds","clubs"].map((s,i) => [s, deal.west.split(".")[i] || ""])),
        };
}

test("pageLoad with a damaged hash keeps the error after the solve queue settles", async () => {
    const helper = loadDdsWeb(createMockDocument());
    const bad = "#deal=N:AK..&sum=nope";
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, { location: { hash: bad } });
    ctx.pageLoad();
    // Allow any empty-diagram solve that was incorrectly queued to finish.
    await Promise.resolve();
    await Promise.resolve();
    if (ctx.solveQueue && typeof ctx.solveQueue.then === "function") {
        await ctx.solveQueue.catch(() => {});
    }
    assert.equal(
        document.element("result").innerHTML,
        "This link is damaged or incomplete."
    );
});

test("loadFromUrl clears an active hand-record session", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.handRecordBoards = [
        { boardNumber: "1", hands: { north: { spades: "A" }, east: { hearts: "A" }, south: { diamonds: "A" }, west: { clubs: "A" } } },
        { boardNumber: "2", hands: { north: { spades: "K" }, east: { hearts: "K" }, south: { diamonds: "K" }, west: { clubs: "K" } } },
    ];
    ctx.handRecordIndex = 0;
    ctx.updateHandRecordNav();
    assert.equal(document.element("hand-record-nav").hidden, false);

    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("sum", ctx.urlChecksum(params));
    ctx.loadFromUrl("#" + params.toString());
    assert.equal(ctx.handRecordBoards.length, 0);
    assert.equal(document.element("hand-record-nav").hidden, true);
});

test("writeUrl and loadFromUrl preserve auto-play history flags via lowercase cards", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.lastDdTablePbn = PART_SCORE_PBN;
    ctx.lastDdTableTricks = PART_SCORE_DD_TRICKS.slice();
    assert.equal(ctx.startPlay("north", "D", 7), true);
    // East leads H2; South is void in hearts so any owned card is legal.
    ctx.appendPlay(ctx.playState, "east", "H2", false);
    ctx.appendPlay(ctx.playState, "south", "S9", true);
    ctx.writeUrl();
    const params = shareParamsFromHash(ctx.location.hash);
    assert.equal(params.get("cards"), "H2s9");

    ctx.loadFromUrl(ctx.location.hash);
    assert.equal(ctx.playState.history.length, 2);
    assert.equal(ctx.playState.history[0].auto, false);
    assert.equal(ctx.playState.history[1].auto, true);
});

test("clearing the hash while deferred cancels the waiting link", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.installShareUrlHandlers();

    const next = new URLSearchParams();
    next.set("deal", PART_SCORE_PBN);
    next.set("vul", "Both");
    next.set("sum", ctx.urlChecksum(next));
    ctx.dealSolveQueued = true;
    ctx.location.hash = "#" + next.toString();
    ctx.dispatchWindowEvent("hashchange");

    ctx.location.hash = "";
    ctx.dispatchWindowEvent("hashchange");
    ctx.dealSolveQueued = false;
    ctx.dealSolvePending = false;
    ctx.flushDeferredShareUrl();
    assert.equal(ctx.getShareVulnerability(), "None");
});

test("writeUrl includes presumed board vulnerability when share vul is None", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.setShareVulnerability("None");
    ctx.updateBoardInfo({ boardNumber: "2", boardNumberKnown: true });
    assert.match(documentBoardInfo(ctx), /Vul:\s*N-S/);
    ctx.writeUrl();
    const params = shareParamsFromHash(ctx.location.hash);
    assert.equal(params.get("vul"), "N-S");
});

test("writeUrl includes presumed board dealer for an imported board", () => {
    // Imported hand-record / PBN boards show Dealer from the board cycle;
    // the share hash must carry dealer= so a copied link restores it.
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.updateBoardInfo({ boardNumber: "2", boardNumberKnown: true });
    assert.match(documentBoardInfo(ctx), /Dealer:\s*East/);
    ctx.writeUrl();
    const params = shareParamsFromHash(ctx.location.hash);
    assert.equal(params.get("dealer"), "E");
});

test("import with explicit Dealer writes dealer into the share URL", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    const text = [
        `[Board "1"]`,
        `[Dealer "S"]`,
        `[Deal "${PART_SCORE_PBN}"]`,
    ].join("\n");
    assert.equal(ctx.importDealFromText(text), "");
    assert.match(documentBoardInfo(ctx), /Dealer:\s*South/);
    ctx.writeUrl();
    assert.equal(shareParamsFromHash(ctx.location.hash).get("dealer"), "S");
});

test("loadFromUrl restores dealer from dealer= into board info", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("dealer", "W");
    params.set("sum", ctx.urlChecksum(params));
    assert.equal(ctx.loadFromUrl("#" + params.toString()), "loaded");
    assert.match(documentBoardInfo(ctx), /Dealer:\s*West/);
    ctx.writeUrl();
    assert.equal(shareParamsFromHash(ctx.location.hash).get("dealer"), "W");
});

test("loadFromUrl with dealer and vul keeps both in board info", () => {
    // A shared imported-board link carries dealer= and vul=; reopening must
    // show both labels, not dealer alone.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("dealer", "E");
    params.set("vul", "N-S");
    params.set("sum", ctx.urlChecksum(params));
    assert.equal(ctx.loadFromUrl("#" + params.toString()), "loaded");
    assert.match(documentBoardInfo(ctx), /Dealer:\s*East/);
    assert.match(documentBoardInfo(ctx), /Vul:\s*N-S/);
    ctx.writeUrl();
    const rewritten = shareParamsFromHash(ctx.location.hash);
    assert.equal(rewritten.get("dealer"), "E");
    assert.equal(rewritten.get("vul"), "N-S");
});

test("loadFromUrl with dealer alone still shows Vul None", () => {
    // vul=None is omitted from the hash; a dealer= link must still restore the
    // Vul line so imported board-1 style shares do not drop vulnerability.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("dealer", "N");
    params.set("sum", ctx.urlChecksum(params));
    assert.equal(ctx.loadFromUrl("#" + params.toString()), "loaded");
    assert.equal(documentBoardInfo(ctx), "Dealer: North\nVul: None");
});

test("imported board share URL round-trips dealer and vulnerability", () => {
    // Board 2 → East / N-S. Copying the link and reloading must restore both.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    assert.equal(
        ctx.importDealFromText(
            [`[Board "2"]`, `[Deal "${PART_SCORE_PBN}"]`].join("\n")
        ),
        ""
    );
    assert.match(documentBoardInfo(ctx), /Dealer:\s*East/);
    assert.match(documentBoardInfo(ctx), /Vul:\s*N-S/);
    ctx.writeUrl();
    const hash = ctx.location.hash;
    assert.equal(shareParamsFromHash(hash).get("dealer"), "E");
    assert.equal(shareParamsFromHash(hash).get("vul"), "N-S");

    const reopen = loadDdsWeb(createMockDocument());
    flushTimers(reopen);
    assert.equal(reopen.loadFromUrl(hash), "loaded");
    assert.match(documentBoardInfo(reopen), /Dealer:\s*East/);
    assert.match(documentBoardInfo(reopen), /Vul:\s*N-S/);
});

test("imported None-vul board keeps Vul after share reload", () => {
    // Board 1 → North / None. dealer= is written; vul= is omitted. Reload must
    // still show Vul: None beside Dealer.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    assert.equal(
        ctx.importDealFromText(
            [`[Board "1"]`, `[Deal "${PART_SCORE_PBN}"]`].join("\n")
        ),
        ""
    );
    assert.equal(documentBoardInfo(ctx), "Dealer: North\nVul: None");
    ctx.writeUrl();
    const hash = ctx.location.hash;
    assert.equal(shareParamsFromHash(hash).get("dealer"), "N");
    assert.equal(shareParamsFromHash(hash).has("vul"), false);

    const reopen = loadDdsWeb(createMockDocument());
    flushTimers(reopen);
    assert.equal(reopen.loadFromUrl(hash), "loaded");
    assert.equal(documentBoardInfo(reopen), "Dealer: North\nVul: None");
});

test("rotateClockwise clears share dealer from a prior hash dealer", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document, {
        scheduleDealSolve() {
            return Promise.resolve();
        },
    });
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.setShareDealer("East");
    ctx.writeUrl();
    assert.equal(shareParamsFromHash(ctx.location.hash).get("dealer"), "E");

    ctx.rotateClockwise();

    assert.equal(ctx.getShareDealer(), null);
    assert.equal(ctx.getEffectiveDealer(), null);
    assert.doesNotMatch(documentBoardInfo(ctx), /Dealer:/);
    ctx.writeUrl();
    assert.equal(shareParamsFromHash(ctx.location.hash).has("dealer"), false);
});

test("parseAllDealsFromText honors Dealer and Vulnerable tags", () => {
    const ctx = loadDdsWeb(createMockDocument());
    const text = [
        `[Board "1"]`,
        `[Dealer "S"]`,
        `[Vulnerable "All"]`,
        `[Deal "${PART_SCORE_PBN}"]`,
    ].join("\n");
    const deals = ctx.parseAllDealsFromText(text);
    // Raw PBN values; display layer normalizes S→South and All→Both.
    assert.equal(deals[0].dealer, "S");
    assert.equal(deals[0].vulnerability, "All");
});

test("import with explicit Vulnerable All shows Both and writes vul=Both", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    const text = [
        `[Board "1"]`,
        `[Vulnerable "All"]`,
        `[Deal "${PART_SCORE_PBN}"]`,
    ].join("\n");
    assert.equal(ctx.importDealFromText(text), "");
    assert.match(documentBoardInfo(ctx), /Vul:\s*Both/);
    ctx.writeUrl();
    assert.equal(shareParamsFromHash(ctx.location.hash).get("vul"), "Both");
});

test("explicit Vulnerable None is not replaced by board-cycle presumed vul", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    // Board 2 cycle would be N-S; explicit None must win and omit vul=.
    ctx.updateBoardInfo({
        boardNumber: "2",
        boardNumberKnown: true,
        vulnerability: "None",
    });
    assert.equal(ctx.getEffectiveVulnerability(), "None");
    ctx.writeUrl();
    assert.equal(shareParamsFromHash(ctx.location.hash).has("vul"), false);
});

test("unknown PBN Dealer falls back to board-cycle presumed dealer", () => {
    // [Dealer "?"] is present but not a seat; Board 2 must still presume East
    // for display and the share URL (same as resolveBoardInfo).
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    assert.equal(
        ctx.importDealFromText(
            [
                `[Board "2"]`,
                `[Dealer "?"]`,
                `[Deal "${PART_SCORE_PBN}"]`,
            ].join("\n")
        ),
        ""
    );
    assert.equal(ctx.getEffectiveDealer(), "East");
    assert.match(documentBoardInfo(ctx), /Dealer:\s*East/);
    ctx.writeUrl();
    assert.equal(shareParamsFromHash(ctx.location.hash).get("dealer"), "E");
});

test("loadFromUrl rejects illegal card ownership in play history", () => {
    const ctx = loadDdsWeb(createMockDocument());
    flushTimers(ctx);
    // DN: East leads. SA belongs to North, so East cannot play it.
    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("dd", PART_SCORE_DD_HEX);
    params.set("play", "DN");
    params.set("cards", "SA");
    params.set("sum", ctx.urlChecksum(params));
    assert.equal(ctx.loadFromUrl("#" + params.toString()), "rejected");
    assert.equal(
        ctx.document.element("result").innerHTML,
        "This link is damaged or incomplete."
    );
    assert.equal(ctx.playState, null);
});

test("loadFromUrl supersedes an in-flight file import", async () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    let releaseSlow;
    const slowText = new Promise((resolve) => {
        releaseSlow = resolve;
    });
    const slowFile = { text: async () => slowText };
    const input = { files: [slowFile] };
    const pending = ctx.handleDealFileSelected(input);

    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("sum", ctx.urlChecksum(params));
    assert.equal(ctx.loadFromUrl("#" + params.toString()), "loaded");
    assert.equal(ctx.handsToPbn(ctx.collectHands()), PART_SCORE_PBN);

    releaseSlow(
        '[Deal "N:AKQJ.AKQJ.T98.T9 5432.5432.32.432 T98.T9.AKQJ.AKQJ 76.876.7654.8765"]'
    );
    await pending;
    assert.equal(
        ctx.handsToPbn(ctx.collectHands()),
        PART_SCORE_PBN,
        "stale file import must not overwrite the share-URL deal"
    );
});

test("loadFromUrl rejects present-but-invalid dd or play before applying", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.lastDdTablePbn = PART_SCORE_PBN;
    ctx.lastDdTableTricks = PART_SCORE_DD_TRICKS.slice();
    assert.equal(ctx.startPlay("north", "D", 7), true);
    ctx.appendPlay(ctx.playState, "east", "H2", false);
    const beforeHistory = ctx.playState.history.map((p) => p.key).join("");

    const brokenDd = new URLSearchParams();
    brokenDd.set("deal", PART_SCORE_PBN);
    brokenDd.set("dd", "broken");
    brokenDd.set("sum", ctx.urlChecksum(brokenDd));
    assert.equal(ctx.loadFromUrl("#" + brokenDd.toString()), "rejected");
    assert.ok(ctx.playState);
    assert.equal(ctx.playState.history.map((p) => p.key).join(""), beforeHistory);

    const badPlay = new URLSearchParams();
    badPlay.set("deal", PART_SCORE_PBN);
    badPlay.set("dd", PART_SCORE_DD_HEX);
    badPlay.set("play", "DX");
    badPlay.set("cards", "SA");
    badPlay.set("sum", ctx.urlChecksum(badPlay));
    assert.equal(ctx.loadFromUrl("#" + badPlay.toString()), "rejected");
    assert.ok(ctx.playState);
    assert.equal(ctx.playState.history.map((p) => p.key).join(""), beforeHistory);

    const cardsWithoutPlay = new URLSearchParams();
    cardsWithoutPlay.set("deal", PART_SCORE_PBN);
    cardsWithoutPlay.set("dd", PART_SCORE_DD_HEX);
    cardsWithoutPlay.set("cards", "H2");
    cardsWithoutPlay.set("sum", ctx.urlChecksum(cardsWithoutPlay));
    assert.equal(ctx.loadFromUrl("#" + cardsWithoutPlay.toString()), "rejected");
    assert.ok(ctx.playState);
    assert.equal(ctx.playState.history.map((p) => p.key).join(""), beforeHistory);
});

test("rejected illegal play link leaves the current position unchanged", () => {
    const document = createMockDocument(PART_SCORE_PBN);
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.shareUrlLoaded = true;
    ctx.lastDdTablePbn = PART_SCORE_PBN;
    ctx.lastDdTableTricks = PART_SCORE_DD_TRICKS.slice();
    assert.equal(ctx.startPlay("north", "D", 7), true);
    ctx.appendPlay(ctx.playState, "east", "H2", false);
    const beforePbn = ctx.handsToPbn(ctx.collectHands());
    const beforeHistory = ctx.playState.history.map((p) => p.key).join("");

    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("dd", PART_SCORE_DD_HEX);
    params.set("play", "DN");
    params.set("cards", "SA");
    params.set("sum", ctx.urlChecksum(params));
    assert.equal(ctx.loadFromUrl("#" + params.toString()), "rejected");

    assert.equal(ctx.handsToPbn(ctx.collectHands()), beforePbn);
    assert.ok(ctx.playState, "existing playState must survive rejection");
    assert.equal(
        ctx.playState.history.map((p) => p.key).join(""),
        beforeHistory
    );
    assert.equal(
        ctx.document.element("result").innerHTML,
        "This link is damaged or incomplete."
    );
});

test("loadFromUrl rejects malformed and follow-suit-illegal card tokens", () => {
    const ctx = loadDdsWeb(createMockDocument());
    flushTimers(ctx);

    const malformed = new URLSearchParams();
    malformed.set("deal", PART_SCORE_PBN);
    malformed.set("dd", PART_SCORE_DD_HEX);
    malformed.set("play", "DN");
    malformed.set("cards", "ZZ");
    malformed.set("sum", ctx.urlChecksum(malformed));
    assert.equal(ctx.loadFromUrl("#" + malformed.toString()), "rejected");
    assert.equal(ctx.playState, null);

    // NN: West leads. After S6, North must follow spades (has AQ85), not HA.
    const revoke = new URLSearchParams();
    revoke.set("deal", PART_SCORE_PBN);
    revoke.set("dd", PART_SCORE_DD_HEX);
    revoke.set("play", "NN");
    revoke.set("cards", "S6HA");
    revoke.set("sum", ctx.urlChecksum(revoke));
    assert.equal(ctx.loadFromUrl("#" + revoke.toString()), "rejected");
    assert.equal(
        ctx.document.element("result").innerHTML,
        "This link is damaged or incomplete."
    );
    assert.equal(ctx.playState, null);
});

test("loadFromUrl rejects an odd-length cards string", () => {
    const ctx = loadDdsWeb(createMockDocument());
    flushTimers(ctx);
    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("dd", PART_SCORE_DD_HEX);
    params.set("play", "DN");
    params.set("cards", "H2S");
    params.set("sum", ctx.urlChecksum(params));
    assert.equal(ctx.loadFromUrl("#" + params.toString()), "rejected");
    assert.equal(ctx.playState, null);
});

test("damaged share-link status is bold without relocating the message", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "dds_web.css"), "utf8");
    const rule = css.match(/#result\.share-url-status-error\s*\{([^}]*)\}/s);
    assert.ok(rule, "#result.share-url-status-error rule present");
    assert.match(rule[1], /font-weight:\s*700/);
    assert.doesNotMatch(rule[1], /text-align:\s*center/);
    assert.doesNotMatch(rule[1], /justify-content:\s*center/);
    assert.doesNotMatch(
        css,
        /\.grid-filler-se:has\(#result\.share-url-status-error\)/
    );
});

test("loadFromUrl marks damaged-link status as bold error", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.loadFromUrl("#deal=N:AK..&sum=nope");
    const result = document.element("result");
    assert.equal(result.innerHTML, "This link is damaged or incomplete.");
    assert.ok(
        result.classList.contains("share-url-status-error"),
        "damaged link uses share-url-status-error"
    );
});

test("successful share load clears the bold error class", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    flushTimers(ctx);
    ctx.loadFromUrl("#deal=N:AK..&sum=nope");
    assert.ok(document.element("result").classList.contains("share-url-status-error"));

    const params = new URLSearchParams();
    params.set("deal", PART_SCORE_PBN);
    params.set("sum", ctx.urlChecksum(params));
    ctx.loadFromUrl("#" + params.toString());
    assert.equal(
        document.element("result").classList.contains("share-url-status-error"),
        false
    );
});

test("normalizeBridgeHolding maps every void representation to empty", () => {
    const ctx = loadDdsWeb(createMockDocument());
    for (const voidText of ["-", "\u0097", "\u2013", "\u2014", "\u00d1"]) {
        assert.equal(ctx.normalizeBridgeHolding(voidText), "");
    }
});

test("parseAllSeatLabelHandRecordBoards extracts Soloway-style boards", () => {
    const ctx = loadDdsWeb(createMockDocument());
    // Boards 1-2 of the Soloway Knockouts sheet, raw holdings as printed
    // (ten as "10", West's board-2 spade void as an em dash).
    const items = [
        ...seatLabelBoardItems(1, 228, 2837, {
            north: ["Q", "KQ54", "AKJ643", "108"],
            west: ["AK52", "7", "Q9852", "A65"],
            east: ["J863", "J6", "7", "QJ9432"],
            south: ["10974", "A109832", "10", "K7"],
        }),
        ...seatLabelBoardItems(2, 587, 2837, {
            north: ["A42", "KJ652", "32", "A73"],
            west: ["\u2014", "Q943", "AK10854", "852"],
            east: ["KQ7653", "7", "J96", "Q64"],
            south: ["J1098", "A108", "Q7", "KJ109"],
        }),
    ];

    const boards = ctx.parseAllSeatLabelHandRecordBoards(items);

    assert.equal(boards.length, 2);
    assert.deepEqual(
        [...boards.map((board) => board.boardNumber)],
        ["1", "2"]
    );
    assert.equal(
        JSON.stringify(boards[0].hands),
        JSON.stringify({
            north: {
                spades: "Q",
                hearts: "KQ54",
                diamonds: "AKJ643",
                clubs: "T8",
            },
            east: {
                spades: "J863",
                hearts: "J6",
                diamonds: "7",
                clubs: "QJ9432",
            },
            south: {
                spades: "T974",
                hearts: "AT9832",
                diamonds: "T",
                clubs: "K7",
            },
            west: {
                spades: "AK52",
                hearts: "7",
                diamonds: "Q9852",
                clubs: "A65",
            },
        })
    );
    assert.equal(boards[1].hands.west.spades, "");
    assert.equal(boards[1].hands.west.diamonds, "AKT854");
    assert.equal(boards[1].hands.south.clubs, "KJT9");
});

test("parseAllSeatLabelHandRecordBoards accepts white suit glyphs", () => {
    // U+2660-U+2667 are all suit symbols; a printout using the white
    // variants (♤♡♢♧) instead of the black ones must parse the same.
    const ctx = loadDdsWeb(createMockDocument());
    const whiteByBlack = {
        "\u2660": "\u2664",
        "\u2665": "\u2661",
        "\u2666": "\u2662",
        "\u2663": "\u2667",
    };
    const items = seatLabelBoardItems(1, 228, 2837, {
        north: ["Q", "KQ54", "AKJ643", "108"],
        west: ["AK52", "7", "Q9852", "A65"],
        east: ["J863", "J6", "7", "QJ9432"],
        south: ["10974", "A109832", "10", "K7"],
    }).map((item) => ({ ...item, text: whiteByBlack[item.text] || item.text }));

    const boards = ctx.parseAllSeatLabelHandRecordBoards(items);

    assert.equal(boards.length, 1);
    assert.equal(boards[0].hands.north.spades, "Q");
    assert.equal(boards[0].hands.north.hearts, "KQ54");
    assert.equal(boards[0].hands.south.diamonds, "T");
    assert.equal(boards[0].hands.east.clubs, "QJ9432");
});

test("parseAllSeatLabelHandRecordBoards extracts boards at twice the print scale", () => {
    // Same layout printed at 2x: seat spacing, suit rows, and holding
    // offsets all double, so fixed coordinate bounds would drop the board.
    const ctx = loadDdsWeb(createMockDocument());
    const items = seatLabelBoardItems(1, 456, 5674, {
        north: ["Q", "KQ54", "AKJ643", "108"],
        west: ["AK52", "7", "Q9852", "A65"],
        east: ["J863", "J6", "7", "QJ9432"],
        south: ["10974", "A109832", "10", "K7"],
    }, 2);

    const boards = ctx.parseAllSeatLabelHandRecordBoards(items);

    assert.equal(boards.length, 1);
    assert.equal(boards[0].hands.north.diamonds, "AKJ643");
    assert.equal(boards[0].hands.east.clubs, "QJ9432");
    assert.equal(boards[0].hands.south.spades, "T974");
    assert.equal(boards[0].hands.west.spades, "AK52");
});

test("parseAllSeatLabelHandRecordBoards keeps adjacent boards at quarter scale", () => {
    // At 0.25x the previous board's East label sits left of, and nearer to,
    // the next board's heading than that board's own East label; picking it
    // would invert the derived scale and silently drop the second board.
    const ctx = loadDdsWeb(createMockDocument());
    const items = [
        ...seatLabelBoardItems(1, 57, 709, {
            north: ["Q", "KQ54", "AKJ643", "108"],
            west: ["AK52", "7", "Q9852", "A65"],
            east: ["J863", "J6", "7", "QJ9432"],
            south: ["10974", "A109832", "10", "K7"],
        }, 0.25),
        ...seatLabelBoardItems(2, 147, 709, {
            north: ["A42", "KJ652", "32", "A73"],
            west: ["\u2014", "Q943", "AK10854", "852"],
            east: ["KQ7653", "7", "J96", "Q64"],
            south: ["J1098", "A108", "Q7", "KJ109"],
        }, 0.25),
    ];

    const boards = ctx.parseAllSeatLabelHandRecordBoards(items);

    assert.equal(boards.length, 2);
    assert.deepEqual(
        [...boards.map((board) => board.boardNumber)],
        ["1", "2"]
    );
    assert.equal(boards[1].hands.east.spades, "KQ7653");
    assert.equal(boards[1].hands.west.spades, "");
});

test("parseAllSeatLabelHandRecordBoards keeps vertically stacked boards at reduced scale", () => {
    // At 0.1x the previous board's South label sits just above the next
    // board's heading (nearer than that board's own South); picking it
    // would fail the South offset check and silently drop the board.
    const ctx = loadDdsWeb(createMockDocument());
    const items = [
        ...seatLabelBoardItems(1, 23, 1000, {
            north: ["Q", "KQ54", "AKJ643", "108"],
            west: ["AK52", "7", "Q9852", "A65"],
            east: ["J863", "J6", "7", "QJ9432"],
            south: ["10974", "A109832", "10", "K7"],
        }, 0.1),
        ...seatLabelBoardItems(2, 23, 1000 - 315 * 0.1, {
            north: ["A42", "KJ652", "32", "A73"],
            west: ["\u2014", "Q943", "AK10854", "852"],
            east: ["KQ7653", "7", "J96", "Q64"],
            south: ["J1098", "A108", "Q7", "KJ109"],
        }, 0.1),
    ];

    const boards = ctx.parseAllSeatLabelHandRecordBoards(items);

    assert.equal(boards.length, 2);
    assert.deepEqual(
        [...boards.map((board) => board.boardNumber)],
        ["1", "2"]
    );
    assert.equal(boards[1].hands.south.spades, "JT98");
    assert.equal(boards[1].hands.east.spades, "KQ7653");
});

test("parseAllSeatLabelHandRecordBoards rejects items without Board headings", () => {
    const ctx = loadDdsWeb(createMockDocument());
    assert.throws(
        () => ctx.parseAllSeatLabelHandRecordBoards([
            { x: 0, y: 0, text: "North" },
            { x: 0, y: -20, text: "\u2660" },
        ]),
        /no seat-label board/i
    );
});

test("extractPdfTextItemsFromContent maps literal Tj and TJ through ToUnicode", () => {
    // Quartz-printed sheets draw suit/star glyphs as literal one-byte codes
    // (!) in fonts whose ToUnicode maps them to the real Unicode points.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const byFont = {
        TT8: {
            map: { 0x21: 0x2660, 0x22: 0x2665, 0x23: 0x2666, 0x24: 0x2663 },
            codeByteWidth: 1,
        },
        TT6: { map: { 0x21: 0x2605 }, codeByteWidth: 1 },
    };
    const content = Buffer.from(
        "BT\n/TT8 12 Tf\n(!) Tj\n(\") Tj\n[(!) 0 (#)] TJ\n"
            + "/TT6 12 Tf\n(!) Tj\nET\n",
        "latin1"
    );
    const items = ctx.extractPdfTextItemsFromContent(
        new Uint8Array(content),
        byFont
    );
    assert.equal(
        Array.from(items, (item) => item.text).join(""),
        "\u2660\u2665\u2660\u2666\u2605"
    );
});

test("extractPdfTextItemsFromContent restores the active font on Q for Tj and TJ", () => {
    // PDF q/Q save and restore the graphics state (including the font).
    // A temporary mapped font inside q...Q must not leak its ToUnicode
    // into literals drawn after Q, or e.g. "Board 2" could decode as
    // "♠oard 2" and board discovery would fail.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const byFont = {
        TT8: { map: { 0x42: 0x2660 }, codeByteWidth: 1 },
    };
    const content = Buffer.from(
        "BT\n/F1 12 Tf\nq\n/TT8 12 Tf\n(B) Tj\n[(B)] TJ\nQ\n(B) Tj\n[(B)] TJ\nET\n",
        "latin1"
    );
    const items = ctx.extractPdfTextItemsFromContent(
        new Uint8Array(content),
        byFont
    );
    assert.equal(
        Array.from(items, (item) => item.text).join(""),
        "\u2660\u2660BB"
    );
});

test("extractPdfTextItemsFromContent treats q/Q only as operators outside comments, names, and strings", () => {
    // A Q inside a % comment, a /Q resource name, or a standalone string
    // operand is not the graphics-state restore operator and must not pop
    // the saved font; only the final bare Q does.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const byFont = {
        TT8: { map: { 0x42: 0x2660 }, codeByteWidth: 1 },
    };
    const content = Buffer.from(
        "BT\n/F1 12 Tf\nq\n/TT8 12 Tf\n(B) Tj\n% Q comment\n"
            + "/Q gs\n(Q)\n(B) Tj\nQ\n(B) Tj\nET\n",
        "latin1"
    );
    const items = ctx.extractPdfTextItemsFromContent(
        new Uint8Array(content),
        byFont
    );
    assert.equal(
        Array.from(items, (item) => item.text).join(""),
        "\u2660\u2660B"
    );
});

test("extractPdfTextItemsFromContent does not borrow another font's ToUnicode for literals", () => {
    // BridgeComposer pages carry a single subset font with a ToUnicode map
    // while the ordinary text fonts have none; literals in those fonts must
    // not be remapped through the subset font's map.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const byFont = {
        TT8: { map: { 0x21: 0x2660 }, codeByteWidth: 1 },
    };
    const content = Buffer.from(
        "BT\n/F1 12 Tf\n(!) Tj\n/TT8 12 Tf\n(!) Tj\nET\n",
        "latin1"
    );
    const items = ctx.extractPdfTextItemsFromContent(
        new Uint8Array(content),
        byFont
    );
    assert.equal(
        Array.from(items, (item) => item.text).join(""),
        "!\u2660"
    );
});

test("pdfLatin1 preserves high bytes even when TextDecoder is available", () => {
    // Browsers expose TextDecoder("latin1") as Windows-1252, which remaps
    // 0x80-0x9F (e.g. 0x80 -> U+20AC). PDF font codes are raw bytes, so
    // pdfLatin1 must stay byte-preserving or later `& 0xff` truncates them.
    const ctx = loadDdsWeb(createMockDocument(), { TextDecoder });
    assert.equal(
        ctx.pdfLatin1(new Uint8Array([0x41, 0x80, 0x97, 0xff])),
        "A\u0080\u0097\u00ff"
    );
});

test("extractPdfTextItemsFromContent maps high-byte literal codes with TextDecoder present", () => {
    const document = createMockDocument();
    const ctx = loadDdsWeb(document, { TextDecoder });
    const byFont = {
        TT8: { map: { 0x80: 0x2660 }, codeByteWidth: 1 },
    };
    const content = Buffer.from(
        "BT\n/TT8 12 Tf\n(\u0080) Tj\n[(\u0080)] TJ\nET\n",
        "latin1"
    );
    const items = ctx.extractPdfTextItemsFromContent(
        new Uint8Array(content),
        byFont
    );
    assert.equal(
        Array.from(items, (item) => item.text).join(""),
        "\u2660\u2660"
    );
});

test("extractPdfTextItemsFromContent keeps literals when font has no ToUnicode", () => {
    // BridgeComposer-style literal bytes (WinAnsi suit glyphs) must pass
    // through untouched when the active font carries no ToUnicode map.
    const document = createMockDocument();
    const ctx = loadDdsWeb(document);
    const content = Buffer.from("BT\n(\u00aa) Tj\nET\n", "latin1");
    const items = ctx.extractPdfTextItemsFromContent(
        new Uint8Array(content),
        { map: Object.create(null), codeByteWidth: 2 }
    );
    assert.equal(Array.from(items, (item) => item.text).join(""), "\u00aa");
});

test("loadAllBoardsFromHandRecordPdf loads Soloway Knockouts seat-label PDF", async () => {
    // macOS-printed ACBL Live sheet: "Board N" headings over full seat
    // names ("North", ...) with Unicode suit glyphs; 30 boards, one page.
    const pdfPath = findHandRecordPdfPath("soloway_knockouts_results.pdf");
    if (!pdfPath) {
        return;
    }
    const { inflateSync } = await import("node:zlib");
    const document = createMockDocument();
    document.__ddsInflateZlib = (bytes) =>
        new Uint8Array(inflateSync(Buffer.from(bytes)));
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const boards = await ctx.loadAllBoardsFromHandRecordPdf(bytes);

    assert.equal(boards.length, 30);
    assert.deepEqual(
        [...boards.map((board) => board.boardNumber)],
        Array.from({ length: 30 }, (_, i) => String(i + 1))
    );
    assert.equal(
        JSON.stringify(boards[0].hands),
        JSON.stringify({
            north: {
                spades: "Q",
                hearts: "KQ54",
                diamonds: "AKJ643",
                clubs: "T8",
            },
            east: {
                spades: "J863",
                hearts: "J6",
                diamonds: "7",
                clubs: "QJ9432",
            },
            south: {
                spades: "T974",
                hearts: "AT9832",
                diamonds: "T",
                clubs: "K7",
            },
            west: {
                spades: "AK52",
                hearts: "7",
                diamonds: "Q9852",
                clubs: "A65",
            },
        })
    );
    // Board 2 West is void in spades; board 30 closes the sheet.
    assert.equal(boards[1].hands.west.spades, "");
    assert.equal(boards[1].hands.west.diamonds, "AKT854");
    assert.equal(boards[29].hands.north.spades, "K83");
    assert.equal(boards[29].hands.south.diamonds, "JT9762");
});

test("loadAllBoardsFromHandRecordPdf loads Soloway KO quarterfinal PDF", async () => {
    // Compact "N Deals" cells like Deep Finesse regionals, but holdings
    // are contiguous ranks ("AKQ98") beside Unicode suit glyphs, with the
    // ten as "10"; 30 boards across two board pages plus an overflow page.
    const pdfPath = findHandRecordPdfPath("soloway_ko_qf_sets_3_and_4.pdf");
    if (!pdfPath) {
        return;
    }
    const { inflateSync } = await import("node:zlib");
    const document = createMockDocument();
    document.__ddsInflateZlib = (bytes) =>
        new Uint8Array(inflateSync(Buffer.from(bytes)));
    const ctx = loadDdsWeb(document);
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const boards = await ctx.loadAllBoardsFromHandRecordPdf(bytes);

    assert.equal(boards.length, 30);
    assert.deepEqual(
        [...boards.map((board) => board.boardNumber)],
        Array.from({ length: 30 }, (_, i) => String(i + 1))
    );
    assert.equal(
        JSON.stringify(boards[0].hands),
        JSON.stringify({
            north: {
                spades: "AKQ98",
                hearts: "72",
                diamonds: "QJT",
                clubs: "J94",
            },
            west: {
                spades: "J63",
                hearts: "J865",
                diamonds: "98",
                clubs: "7532",
            },
            east: {
                spades: "74",
                hearts: "Q3",
                diamonds: "AK7432",
                clubs: "QT6",
            },
            south: {
                spades: "T52",
                hearts: "AKT94",
                diamonds: "65",
                clubs: "AK8",
            },
        })
    );
    // Every board must be a complete, duplicate-free deal.
    for (const board of boards) {
        for (const suit of ["spades", "hearts", "diamonds", "clubs"]) {
            const ranks = ["north", "east", "south", "west"]
                .map((seat) => board.hands[seat][suit])
                .join("");
            assert.equal(
                [...ranks].sort().join(""),
                [..."AKQJT98765432"].sort().join(""),
                "board " + board.boardNumber + " " + suit
            );
        }
    }
    // Board 19 opens the second board page.
    assert.equal(boards[18].hands.north.spades, "K4");
    assert.equal(boards[18].hands.north.hearts, "AKQ8");
    assert.equal(boards[18].hands.east.diamonds, "JT98");
    assert.equal(boards[18].hands.south.clubs, "T2");
});
