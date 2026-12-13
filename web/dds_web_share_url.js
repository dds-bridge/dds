// Copyright 2020-2026 Adam Wildavsky
//
//   Use of this source code is governed by an MIT-style
//   license that can be found in the LICENSE file or at
//   https://opensource.org/licenses/MIT

// Shareable URL hash for DDS Web (macroxue bridge-solver style).
// The hash mirrors deal, dealer, vulnerability, DD table and play so a copied
// link reopens the same position, e.g.
//   #deal=N:....&dealer=E&vul=N-S&dd=<20 hex>&play=DN&cards=H2&sum=<checksum>
// Loaded after sample deals and before dds_web.js.

/* eslint-env es6 */
/* exported encodeDd decodeDd urlChecksum writeUrl updateUrl loadFromUrl
            setShareVulnerability getShareVulnerability
            setShareDealer getShareDealer setShareUrlDebounceMs
            installShareUrlHandlers paintDdTableFromTricks */

"use strict";

(function (global) {
    // DDS CalcDDtablePBN res_table order: strains S,H,D,C,N × seats N,E,S,W.
    const DD_STRAINS = ["S", "H", "D", "C", "N"];
    const DD_SEAT_LETTERS = ["N", "E", "S", "W"];
    const SHARE_VULNERABILITIES = ["None", "N-S", "E-W", "Both"];
    const VUL_ALIASES = {
        None: "None",
        Love: "None",
        "-": "None",
        "N-S": "N-S",
        NS: "N-S",
        "E-W": "E-W",
        EW: "E-W",
        Both: "Both",
        All: "Both",
    };
    const SHARE_DEALER_LETTER = {
        N: "N",
        North: "N",
        E: "E",
        East: "E",
        S: "S",
        South: "S",
        W: "W",
        West: "W",
    };
    const SHARE_DEALER_DISPLAY = {
        N: "North",
        E: "East",
        S: "South",
        W: "West",
        North: "North",
        East: "East",
        South: "South",
        West: "West",
    };
    const SEAT_FROM_LETTER = {
        N: "north",
        E: "east",
        S: "south",
        W: "west",
    };

    let shareUrlLoaded = false;
    let shareUrlTimer = null;
    let shareUrlDebounceMs = 200;
    let deferredShareUrlHash = null;
    let shareVulnerability = "None";
    let shareDealer = null;
    const LINK_WAITING_NOTE = " The new link opens when this finishes.";

    function encodeDd(tricks) {
        if (!tricks || tricks.length !== 20) {
            return "";
        }
        return tricks.map((n) => Number(n).toString(16)).join("");
    }

    // Back to a 20-int res_table snapshot, or null if malformed.
    function decodeDd(dd, numTricks) {
        if (!/^[0-9a-d]{20}$/i.test(String(dd || ""))) {
            return null;
        }
        const tricks = [...String(dd)].map((c) => parseInt(c, 16));
        if (tricks.some((t) => t > numTricks)) {
            return null;
        }
        return tricks;
    }

    // 32-bit FNV-1a in base 36 of the params other than sum: catches typos and
    // truncation. Over decoded values, so a link survives apps that re-encode
    // it (e.g. %3A back to ':').
    function urlChecksum(params) {
        const text = [...params]
            .filter(([key]) => key !== "sum")
            .map(([key, value]) => key + "=" + value)
            .join("&");
        let h = 0x811c9dc5;
        for (let i = 0; i < text.length; ++i) {
            h ^= text.charCodeAt(i);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        return h.toString(36);
    }

    function normalizeShareVulnerability(raw) {
        if (raw == null || raw === "") {
            return "None";
        }
        const key = String(raw).trim();
        if (Object.prototype.hasOwnProperty.call(VUL_ALIASES, key)) {
            return VUL_ALIASES[key];
        }
        return SHARE_VULNERABILITIES.includes(key) ? key : "None";
    }

    function setShareVulnerability(vul) {
        shareVulnerability = normalizeShareVulnerability(vul);
        if (typeof global.refreshShareBoardInfo === "function") {
            global.refreshShareBoardInfo();
        } else {
            paintShareVulnerability();
        }
        updateUrl();
    }

    function getShareVulnerability() {
        return shareVulnerability;
    }

    function normalizeShareDealer(raw) {
        if (raw == null || raw === "") {
            return null;
        }
        const key = String(raw).trim();
        if (Object.prototype.hasOwnProperty.call(SHARE_DEALER_DISPLAY, key)) {
            return SHARE_DEALER_DISPLAY[key];
        }
        const upper = key.toUpperCase();
        if (Object.prototype.hasOwnProperty.call(SHARE_DEALER_DISPLAY, upper)) {
            return SHARE_DEALER_DISPLAY[upper];
        }
        return null;
    }

    function setShareDealer(dealer) {
        shareDealer = normalizeShareDealer(dealer);
        if (typeof global.refreshShareBoardInfo === "function") {
            global.refreshShareBoardInfo();
        }
        updateUrl();
    }

    function getShareDealer() {
        return shareDealer;
    }

    function paintShareVulnerability() {
        const el = global.document && global.document.getElementById("board-info");
        if (!el) {
            return;
        }
        if (shareVulnerability === "None") {
            // Keep dealer lines from board-info helpers when present.
            if (typeof global.refreshShareBoardInfo === "function") {
                return;
            }
            el.textContent = "";
            el.hidden = true;
            return;
        }
        const existing = String(el.textContent || "");
        const withoutVul = existing
            .split("\n")
            .filter((line) => !/^Vul:/i.test(line.trim()))
            .join("\n")
            .trim();
        const lines = [];
        if (withoutVul) {
            lines.push(withoutVul);
        }
        lines.push("Vul: " + shareVulnerability);
        el.textContent = lines.join("\n");
        el.hidden = false;
    }

    function setShareUrlDebounceMs(ms) {
        shareUrlDebounceMs = Number(ms);
        if (shareUrlDebounceMs <= 0 && shareUrlTimer != null) {
            clearTimeout(shareUrlTimer);
            shareUrlTimer = null;
        }
    }

    function dealTricksCount(hands) {
        if (!hands) {
            return 0;
        }
        const dirs = global.DIRECTIONS || ["north", "east", "south", "west"];
        return (hands[dirs[0]] || []).length;
    }

    function currentDealPbn() {
        if (
            typeof global.collectHands !== "function" ||
            typeof global.handsToPbn !== "function" ||
            typeof global.inputIsValid !== "function"
        ) {
            return null;
        }
        const hands = global.collectHands();
        if (global.inputIsValid(hands).length) {
            return null;
        }
        return global.handsToPbn(hands);
    }

    function playCardsString(state) {
        if (!state || !state.history || !state.history.length) {
            return "";
        }
        // Uppercase = manual choice; lowercase = automatic follow-up so Undo
        // can still remove a forced card together with its parent choice.
        return state.history.map((play) => {
            const key = String(play.key).toUpperCase();
            return play.auto ? key.toLowerCase() : key;
        }).join("");
    }

    function playParam(state) {
        if (!state) {
            return "";
        }
        const denom = String(state.denomination || "").toUpperCase();
        const declarer = String(state.declarer || "");
        if (!denom || !declarer) {
            return "";
        }
        return denom + declarer.charAt(0).toUpperCase();
    }

    function writeUrl() {
        if (!shareUrlLoaded) {
            return;
        }
        // Leave a link waiting on a solve in the address bar.
        if (deferredShareUrlHash !== null) {
            return;
        }
        const location = global.location || (global.window && global.window.location);
        const history = global.history || (global.window && global.window.history);
        if (!location || !history || typeof history.replaceState !== "function") {
            return;
        }
        const params = new URLSearchParams();
        const deal = currentDealPbn();
        if (deal) {
            params.set("deal", deal);
            // Prefer explicit share/hash dealer; otherwise board-presumed
            // dealer so imported hand-record / PBN boards round-trip.
            const dealer = typeof global.getEffectiveDealer === "function"
                ? global.getEffectiveDealer()
                : shareDealer;
            if (dealer) {
                const letter = SHARE_DEALER_LETTER[dealer] ||
                    SHARE_DEALER_LETTER[String(dealer).charAt(0).toUpperCase()];
                if (letter) {
                    params.set("dealer", letter);
                }
            }
            // Prefer explicit share/hash vul; otherwise the displayed
            // board-presumed value so imported boards round-trip.
            const vul = typeof global.getEffectiveVulnerability === "function"
                ? global.getEffectiveVulnerability()
                : shareVulnerability;
            if (vul && vul !== "None") {
                params.set("vul", vul);
            }
            if (
                global.lastDdTableTricks &&
                global.lastDdTableTricks.length === 20 &&
                global.lastDdTablePbn === deal
            ) {
                params.set("dd", encodeDd(global.lastDdTableTricks));
            }
            if (typeof global.isPlayMode === "function" && global.isPlayMode() &&
                    global.playState && params.get("dd")) {
                const play = playParam(global.playState);
                if (play) {
                    params.set("play", play);
                    const cards = playCardsString(global.playState);
                    if (cards) {
                        params.set("cards", cards);
                    }
                }
            }
            params.set("sum", urlChecksum(params));
        }
        const hash = deal ? "#" + params.toString() : "";
        if (hash === location.hash) {
            return;
        }
        try {
            history.replaceState(
                null,
                "",
                hash || location.pathname + location.search
            );
        } catch (err) {
            console.warn("URL not updated:", err);
        }
    }

    function updateUrl() {
        if (!shareUrlLoaded) {
            return;
        }
        if (shareUrlTimer != null) {
            clearTimeout(shareUrlTimer);
            shareUrlTimer = null;
        }
        if (shareUrlDebounceMs <= 0) {
            writeUrl();
            return;
        }
        shareUrlTimer = setTimeout(() => {
            shareUrlTimer = null;
            writeUrl();
        }, shareUrlDebounceMs);
    }

    function setStatusMessage(message, options) {
        const result = global.document && global.document.getElementById("result");
        if (!result) {
            return;
        }
        result.innerHTML = message;
        if (!result.classList) {
            return;
        }
        if (options && options.error) {
            result.classList.add("share-url-status-error");
        } else {
            result.classList.remove("share-url-status-error");
        }
    }

    function paintDdTableFromTricks(tricks) {
        const table = global.document && global.document.getElementById("result-table");
        if (!table || !table.rows || !tricks || tricks.length !== 20) {
            return false;
        }
        const denominations = global.DENOMINATIONS || ["C", "D", "H", "S", "N"];
        const directions = global.DIRECTIONS || ["north", "east", "south", "west"];
        const dirToHand = global.DIR_TO_HAND || {
            north: 0,
            east: 1,
            south: 2,
            west: 3,
        };
        const hands = typeof global.collectHands === "function"
            ? global.collectHands()
            : null;
        const remainingTricks = hands
            ? (hands[directions[0]] || []).length
            : 13;
        const seatOnLead = typeof global.dealIsPartial === "function" &&
            hands != null &&
            global.dealIsPartial(hands);
        for (let strainIndex = 0; strainIndex < DD_STRAINS.length; strainIndex++) {
            const denomination = DD_STRAINS[strainIndex];
            const column = denominations.indexOf(denomination) + 1;
            if (column < 1) {
                continue;
            }
            const declarerTricksForStrain = tricks.slice(
                strainIndex * 4,
                strainIndex * 4 + 4
            );
            for (let seatIndex = 0; seatIndex < DD_SEAT_LETTERS.length; seatIndex++) {
                const direction = directions[seatIndex];
                const row = directions.indexOf(direction) + 1;
                const cell = table.rows[row] && table.rows[row].cells[column];
                if (!cell) {
                    continue;
                }
                if (typeof global.ddMatrixCellTricks === "function") {
                    cell.innerHTML = String(global.ddMatrixCellTricks({
                        seatHand: dirToHand[direction],
                        remainingTricks,
                        declarerTricksForStrain,
                        seatOnLead,
                    }));
                } else {
                    cell.innerHTML = String(tricks[strainIndex * 4 + seatIndex]);
                }
            }
        }
        return true;
    }

    function parseShareUrlDeal(dealPbn) {
        if (typeof global.parseFirstDealFromText !== "function") {
            return null;
        }
        try {
            return global.parseFirstDealFromText('[Deal "' + dealPbn + '"]');
        } catch (_err) {
            return null;
        }
    }

    // Build Card hands from a parsed deal without touching the diagram.
    function candidateHandsFromDeal(deal) {
        if (!deal || typeof global.Card !== "function") {
            return null;
        }
        const directions = global.DIRECTIONS ||
            ["north", "east", "south", "west"];
        const suits = global.SUITS ||
            ["spades", "hearts", "diamonds", "clubs"];
        const pips = global.PIPS || "AKQJT98765432";
        const hands = {};
        for (const direction of directions) {
            hands[direction] = [];
            const parts = String(deal[direction] || "").split(".");
            for (let i = 0; i < suits.length; i++) {
                const holding = parts[i] || "";
                for (const pip of holding) {
                    const upper = pip.toUpperCase();
                    if (pips.includes(upper)) {
                        hands[direction].push(new global.Card(suits[i], upper));
                    }
                }
            }
        }
        return hands;
    }

    function fillDealFromPbn(dealPbn) {
        const deal = parseShareUrlDeal(dealPbn);
        if (!deal) {
            return "Couldn't use the deal in the link.";
        }
        // Drop any in-flight Open… import so its post-await apply cannot
        // overwrite the linked deal after this commit.
        if (typeof global.invalidateDealFileSelection === "function") {
            global.invalidateDealFileSelection();
        }
        if (typeof global.clearHandRecordSession === "function") {
            global.clearHandRecordSession();
        }
        if (typeof global.fillFormWithTestData === "function") {
            global.fillFormWithTestData([
                deal.north,
                deal.east,
                deal.south,
                deal.west,
            ]);
        }
        return "";
    }

    function tricksForContract(tricks, denomination, declarer) {
        const strainIndex = DD_STRAINS.indexOf(String(denomination).toUpperCase());
        const seatIndex = (global.DIRECTIONS || ["north", "east", "south", "west"])
            .indexOf(declarer);
        if (strainIndex < 0 || seatIndex < 0 || !tricks) {
            return null;
        }
        return tricks[strainIndex * 4 + seatIndex];
    }

    function displayTricksForContract(tricks, denomination, seat, handsOverride) {
        const raw = tricksForContract(tricks, denomination, seat);
        if (raw == null) {
            return null;
        }
        const directions = global.DIRECTIONS || ["north", "east", "south", "west"];
        const dirToHand = global.DIR_TO_HAND || {
            north: 0,
            east: 1,
            south: 2,
            west: 3,
        };
        const hands = handsOverride ||
            (typeof global.collectHands === "function"
                ? global.collectHands()
                : null);
        const partial = typeof global.dealIsPartial === "function" &&
            hands != null &&
            global.dealIsPartial(hands);
        if (!partial || typeof global.ddMatrixCellTricks !== "function") {
            return raw;
        }
        const strainIndex = DD_STRAINS.indexOf(String(denomination).toUpperCase());
        return global.ddMatrixCellTricks({
            seatHand: dirToHand[seat],
            remainingTricks: (hands[directions[0]] || []).length,
            declarerTricksForStrain: tricks.slice(
                strainIndex * 4,
                strainIndex * 4 + 4
            ),
            seatOnLead: true,
        });
    }

    function restoreContractSelection(direction, denomination) {
        global.selectedContractState = { direction, denomination };
        const table = global.document &&
            global.document.getElementById("result-table");
        if (table && table.rows) {
            const directions = global.DIRECTIONS ||
                ["north", "east", "south", "west"];
            const denominations = global.DENOMINATIONS ||
                ["C", "D", "H", "S", "N"];
            for (let row = 1; row <= 4; row++) {
                for (let column = 1; column <= 5; column++) {
                    const cell = table.rows[row] && table.rows[row].cells[column];
                    if (cell && cell.classList) {
                        cell.classList.remove("result-cell-selected");
                    }
                }
            }
            const row = directions.indexOf(direction) + 1;
            const column = denominations.indexOf(denomination) + 1;
            const cell = table.rows[row] && table.rows[row].cells[column];
            if (cell && cell.classList) {
                cell.classList.add("result-cell-selected");
            }
        }
        if (typeof global.updateContractStatus === "function") {
            global.updateContractStatus();
        }
    }

    // Parse cards= tokens. Returns null when syntax is damaged (odd length,
    // unknown suit/rank). Lowercase tokens remain auto-play markers.
    function parseShareUrlCards(cards) {
        const cardText = String(cards || "").replace(/[^A-Za-z0-9]/g, "");
        if (cardText.length % 2 !== 0) {
            return null;
        }
        const pips = global.PIPS || "AKQJT98765432";
        const parsed = [];
        for (let i = 0; i < cardText.length; i += 2) {
            const raw = cardText.slice(i, i + 2);
            const key = raw.toUpperCase();
            const suit = key.charAt(0);
            const pip = key.charAt(1);
            if (!"SHDC".includes(suit) || !pips.includes(pip)) {
                return null;
            }
            parsed.push({ key, auto: raw !== key });
        }
        return parsed;
    }

    function shareUrlSeatOwnsCard(state, seat, key) {
        if (typeof global.remainingCardsForSeat !== "function") {
            return false;
        }
        return global.remainingCardsForSeat(state, seat).some(
            (card) => card.key() === key
        );
    }

    function shareUrlCardFollowsSuit(state, seat, key) {
        if (typeof global.replayPlayState !== "function" ||
                typeof global.remainingCardsForSeat !== "function") {
            return false;
        }
        const replay = global.replayPlayState(state);
        const trick = replay.trick || [];
        if (trick.length === 0) {
            return true;
        }
        const leadSuit = trick[0].key.charAt(0);
        if (key.charAt(0) === leadSuit) {
            return true;
        }
        return !global.remainingCardsForSeat(state, seat).some(
            (card) => card.key().charAt(0) === leadSuit
        );
    }

    // Dry-run card history on a temporary play state: ownership, prior use,
    // follow-suit, and length. Does not mutate the live playState.
    function shareUrlCardHistoryIsLegal(preview, parsedCards) {
        if (!preview || !parsedCards ||
                typeof global.replayPlayState !== "function" ||
                typeof global.appendPlay !== "function") {
            return false;
        }
        const maxCards = typeof global.playDealCardCount === "function"
            ? global.playDealCardCount(preview)
            : 0;
        if (parsedCards.length > maxCards) {
            return false;
        }
        const temp = {
            hands: preview.hands,
            trumpLetter: preview.trumpLetter,
            leadSeat: preview.leadSeat,
            history: preview.history.slice(),
        };
        for (const { key } of parsedCards) {
            const nextSeat = global.replayPlayState(temp).seat;
            if (
                !nextSeat ||
                !shareUrlSeatOwnsCard(temp, nextSeat, key) ||
                !shareUrlCardFollowsSuit(temp, nextSeat, key)
            ) {
                return false;
            }
            global.appendPlay(temp, nextSeat, key, false);
        }
        return true;
    }

    // Validate play/cards against candidate hands without mutating the page.
    // Returns null when the payload is illegal or incomplete.
    function evaluateShareUrlPlay(play, cards, tricks, hands) {
        if (!/^[CDHSN][NESW]$/.test(play) || !hands ||
                typeof global.createPlayState !== "function") {
            return null;
        }
        const denomination = play.charAt(0);
        const seat = SEAT_FROM_LETTER[play.charAt(1)];
        const target = displayTricksForContract(
            tricks,
            denomination,
            seat,
            hands
        );
        if (target == null) {
            return null;
        }
        const partial = typeof global.dealIsPartial === "function" &&
            global.dealIsPartial(hands);
        // Full deals: seat is declarer (LHO leads). Partial: seat is on lead.
        const leadSeat = partial ? seat : null;
        const parsedCards = parseShareUrlCards(cards);
        if (parsedCards == null) {
            return null;
        }
        const preview = global.createPlayState({
            hands,
            declarer: seat,
            denomination,
            targetTricks: target,
            leadSeat,
        });
        if (!shareUrlCardHistoryIsLegal(preview, parsedCards)) {
            return null;
        }
        return {
            denomination,
            seat,
            target,
            leadSeat,
            parsedCards,
        };
    }

    // Apply a previously validated play payload. Returns false only if startPlay
    // fails after the diagram has already been replaced.
    function resumeShareUrlPlay(plan) {
        if (!plan || typeof global.startPlay !== "function") {
            return false;
        }
        restoreContractSelection(plan.seat, plan.denomination);
        if (!global.startPlay(
            plan.seat,
            plan.denomination,
            plan.target,
            plan.leadSeat
        )) {
            return false;
        }
        // Undo leaves autoplay off so a forced card stays visible; restore the
        // same position instead of letting refreshPlayTricks auto-advance.
        if (global.playState) {
            global.playState.autoPlay = false;
        }
        if (plan.parsedCards.length && global.playState &&
                typeof global.appendPlay === "function" &&
                typeof global.replayPlayState === "function") {
            for (const { key, auto } of plan.parsedCards) {
                const nextSeat = global.replayPlayState(global.playState).seat;
                if (!nextSeat) {
                    return false;
                }
                global.appendPlay(global.playState, nextSeat, key, auto);
            }
        }
        if (typeof global.renderPlayUi === "function") {
            global.renderPlayUi();
        }
        if (typeof global.scheduleDealSolve === "function") {
            void global.scheduleDealSolve();
        }
        return true;
    }

    function isShareUrlBusy() {
        if (global.shareUrlBusy) {
            return true;
        }
        return !!(global.dealSolveQueued || global.dealSolvePending);
    }

    // Returns "empty" | "loaded" | "rejected" so pageLoad can skip the initial
    // empty-diagram solve when a damaged hash must keep its status message.
    function loadFromUrl(hash) {
        shareUrlLoaded = true;
        const location = global.location || (global.window && global.window.location);
        const rawHash = hash == null
            ? (location && location.hash) || ""
            : String(hash);

        // A plain URL gets the link to the page's current deal (if any).
        if (!rawHash || rawHash === "#") {
            deferredShareUrlHash = null;
            updateUrl();
            return "empty";
        }

        const reject = (message) => {
            setStatusMessage(message, { error: true });
            updateUrl();
            return "rejected";
        };

        const params = new URLSearchParams(rawHash.replace(/^#/, ""));
        const deal = params.get("deal");
        if (params.get("sum") !== urlChecksum(params) || !deal) {
            return reject("This link is damaged or incomplete.");
        }

        // Parse and validate the full payload against candidate hands before
        // touching the diagram, hand-record session, or live playState.
        const parsedDeal = parseShareUrlDeal(deal);
        if (!parsedDeal) {
            return reject("Couldn't use the deal in the link.");
        }
        const candidateHands = candidateHandsFromDeal(parsedDeal);
        if (!candidateHands) {
            return reject("Couldn't use the deal in the link.");
        }
        if (typeof global.inputIsValid === "function") {
            const message = global.inputIsValid(candidateHands);
            if (message) {
                return reject("Couldn't use the deal in the link: " + message);
            }
        }

        const numTricks = dealTricksCount(candidateHands) || 13;
        const ddRaw = params.has("dd") ? String(params.get("dd") || "") : "";
        const dd = ddRaw ? decodeDd(ddRaw, numTricks) : null;
        if (ddRaw && !dd) {
            return reject("This link is damaged or incomplete.");
        }

        const play = params.has("play") ? String(params.get("play") || "") : "";
        const cardsRaw = params.has("cards")
            ? String(params.get("cards") || "")
            : "";
        if (cardsRaw && !play) {
            return reject("This link is damaged or incomplete.");
        }
        let playPlan = null;
        if (play) {
            if (!/^[CDHSN][NESW]$/.test(play) || !dd) {
                return reject("This link is damaged or incomplete.");
            }
            playPlan = evaluateShareUrlPlay(
                play,
                cardsRaw,
                dd,
                candidateHands
            );
            if (!playPlan) {
                return reject("This link is damaged or incomplete.");
            }
        }

        const error = fillDealFromPbn(deal);
        if (error) {
            return reject(error);
        }

        const vul = params.get("vul");
        shareVulnerability = SHARE_VULNERABILITIES.includes(vul)
            ? vul
            : normalizeShareVulnerability(vul);
        shareDealer = params.has("dealer")
            ? normalizeShareDealer(params.get("dealer"))
            : null;
        if (typeof global.refreshShareBoardInfo === "function") {
            global.refreshShareBoardInfo();
        } else {
            paintShareVulnerability();
        }

        const hands = typeof global.collectHands === "function"
            ? global.collectHands()
            : candidateHands;
        if (!dd) {
            setStatusMessage("Loaded deal from link.");
            updateUrl();
            return "loaded";
        }

        global.lastDdTableTricks = dd.slice();
        global.lastDdTablePbn =
            typeof global.handsToPbn === "function" && hands
                ? global.handsToPbn(hands)
                : deal;
        paintDdTableFromTricks(dd);
        if (typeof global.updateResultTableHint === "function" && hands) {
            global.updateResultTableHint(hands);
        }
        setStatusMessage("Loaded deal and DD table from link.");

        if (playPlan && !resumeShareUrlPlay(playPlan)) {
            return reject("This link is damaged or incomplete.");
        }
        deferredShareUrlHash = null;
        updateUrl();
        return "loaded";
    }

    function installShareUrlHandlers() {
        const win = global.window || global;
        if (!win || typeof win.addEventListener !== "function") {
            return;
        }
        win.addEventListener("hashchange", () => {
            const location = global.location || win.location;
            if (!location) {
                return;
            }
            if (!location.hash) {
                // Cancels any deferred link waiting on a busy solve.
                loadFromUrl("");
                return;
            }
            if (isShareUrlBusy()) {
                deferredShareUrlHash = location.hash;
                const result = global.document &&
                    global.document.getElementById("result");
                if (
                    result &&
                    !String(result.innerHTML || "").endsWith(LINK_WAITING_NOTE)
                ) {
                    result.innerHTML = String(result.innerHTML || "") +
                        LINK_WAITING_NOTE;
                }
                return;
            }
            loadFromUrl();
        });
    }

    function flushDeferredShareUrl() {
        if (deferredShareUrlHash == null || isShareUrlBusy()) {
            return;
        }
        const hash = deferredShareUrlHash;
        deferredShareUrlHash = null;
        loadFromUrl(hash);
    }

    Object.defineProperty(global, "shareUrlLoaded", {
        get() {
            return shareUrlLoaded;
        },
        set(value) {
            shareUrlLoaded = !!value;
        },
        configurable: true,
    });

    global.encodeDd = encodeDd;
    global.decodeDd = decodeDd;
    global.urlChecksum = urlChecksum;
    global.writeUrl = writeUrl;
    global.updateUrl = updateUrl;
    global.loadFromUrl = loadFromUrl;
    global.setShareVulnerability = setShareVulnerability;
    global.getShareVulnerability = getShareVulnerability;
    global.setShareDealer = setShareDealer;
    global.getShareDealer = getShareDealer;
    global.setShareUrlDebounceMs = setShareUrlDebounceMs;
    global.installShareUrlHandlers = installShareUrlHandlers;
    global.paintDdTableFromTricks = paintDdTableFromTricks;
    global.flushDeferredShareUrl = flushDeferredShareUrl;
    global.paintShareVulnerability = paintShareVulnerability;
})(typeof globalThis !== "undefined" ? globalThis : this);
