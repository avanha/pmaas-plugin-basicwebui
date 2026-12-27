"use strict";
// Tests for content/static/js/chart.js, with fakes for the clock, timers, requests and the view.
// Run with: node js_test/chart_test.js (the Go test page_js_test.go does).
var assert = require("assert");
var chart = require("../content/static/js/chart.js");

var tests = [];
function test(name, fn) { tests.push([name, fn]); }

var HOUR = 3600 * 1000;
var DAY = 24 * HOUR;
var MINUTE = 60 * 1000;
var T0 = Date.UTC(2026, 11, 27, 12, 0, 0);

function fakeClock() {
    var c = {time: T0, timers: [], nextId: 1};
    c.now = function () { return c.time; };
    c.setTimer = function (fn, ms) { var id = c.nextId++; c.timers.push({id: id, at: c.time + ms, fn: fn}); return id; };
    c.clearTimer = function (id) { c.timers = c.timers.filter(function (t) { return t.id !== id; }); };
    c.advance = function (ms) {
        var end = c.time + ms;
        for (;;) {
            var due = c.timers.filter(function (t) { return t.at <= end; }).sort(function (a, b) { return a.at - b.at; })[0];
            if (!due) { break; }
            c.timers = c.timers.filter(function (t) { return t !== due; });
            c.time = Math.max(c.time, due.at);
            due.fn();
        }
        c.time = end;
    };
    return c;
}

var SERIES = [
    {name: "temperature", label: "Temperature", color: "#e4572e", axis: "left"},
    {name: "humidity", label: "Humidity", color: "#2e86de", axis: "right"}
];

function answer(overrides) {
    var a = {
        times: [1000, 1300, 1600],
        columns: [
            {name: "temperature", unit: "C", values: [20, null, 21]},
            {name: "humidity", unit: "%", values: [40, 41, null]}
        ],
        timeZone: "America/New_York"
    };
    for (var k in overrides) { a[k] = overrides[k]; }
    return a;
}

// --- RangeWindow ---

test("a window ends now and follows it", function () {
    var c = fakeClock();
    var w = new chart.RangeWindow(c.now, "24h");
    assert.strictEqual(w.to(), T0);
    assert.strictEqual(w.from(), T0 - DAY);
    assert.ok(w.atNow());
    c.advance(HOUR);
    assert.strictEqual(w.to(), T0 + HOUR);
});

test("previous moves the window back by its range, and it stops following now", function () {
    var c = fakeClock();
    var w = new chart.RangeWindow(c.now, "7d");
    w.previous();
    assert.strictEqual(w.to(), T0 - 7 * DAY);
    assert.strictEqual(w.from(), T0 - 14 * DAY);
    assert.ok(!w.atNow());
    c.advance(HOUR);
    assert.strictEqual(w.to(), T0 - 7 * DAY);
});

test("next moves forward, and reaching now makes the window follow it again", function () {
    var c = fakeClock();
    var w = new chart.RangeWindow(c.now, "24h");
    w.previous();
    w.previous();
    w.next();
    assert.strictEqual(w.to(), T0 - DAY);
    assert.ok(!w.atNow());
    w.next();
    assert.ok(w.atNow());
    w.next();
    assert.ok(w.atNow());
});

test("next never goes past now even when the range is longer than what is left", function () {
    var c = fakeClock();
    var w = new chart.RangeWindow(c.now, "24h");
    w.previous();
    w.setRange("30d");
    w.next();
    assert.ok(w.atNow());
});

test("a different range keeps the end of the window, and now goes back to following the clock", function () {
    var c = fakeClock();
    var w = new chart.RangeWindow(c.now, "24h");
    w.previous();
    var end = w.to();
    w.setRange("7d");
    assert.strictEqual(w.to(), end);
    assert.strictEqual(w.from(), end - 7 * DAY);
    w.goToNow();
    assert.ok(w.atNow());
});

test("an unknown default range is the first one", function () {
    assert.strictEqual(new chart.RangeWindow(fakeClock().now, "bogus").range.key, "24h");
});

// --- helpers ---

test("the data address has the range in whole seconds and how many points", function () {
    assert.strictEqual(chart.dataUrl("/entity/a%2Fb/data?source=climate", 1500, 9500, 300),
        "/entity/a%2Fb/data?source=climate&from=1&to=10&maxPoints=300");
    assert.strictEqual(chart.dataUrl("/x", 0, 1000, 5), "/x?from=0&to=1&maxPoints=5");
});

test("points follow the width, within limits", function () {
    assert.strictEqual(chart.pointsFor(0), 100);
    assert.strictEqual(chart.pointsFor(50), 100);
    assert.strictEqual(chart.pointsFor(640), 640);
    assert.strictEqual(chart.pointsFor(4000), 1000);
});

test("Celsius is shown with its degree sign and other units as sent", function () {
    assert.strictEqual(chart.unitLabel("C"), "\u00b0C");
    assert.strictEqual(chart.unitLabel("%"), "%");
    assert.strictEqual(chart.unitLabel(undefined), "");
});

test("the plot is the times and a column for each series that was described and answered", function () {
    var m = chart.plotModel(answer(), SERIES);
    assert.ok(!m.empty);
    assert.deepStrictEqual(m.data, [[1000, 1300, 1600], [20, null, 21], [40, 41, null]]);
    assert.deepStrictEqual(m.series.map(function (s) { return s.unit; }), ["\u00b0C", "%"]);
    assert.strictEqual(m.timeZone, "America/New_York");
});

test("a column the page did not describe is left out, and a described one the answer lacks is too", function () {
    var m = chart.plotModel(answer({columns: [
        {name: "temperature", unit: "C", values: [1, 2, 3]}, {name: "rssi", unit: "", values: [1, 2, 3]}]}), SERIES);
    assert.deepStrictEqual(m.series.map(function (s) { return s.config.name; }), ["temperature"]);
    assert.strictEqual(m.data.length, 2);
});

test("a column that does not line up with the times is not plotted", function () {
    var m = chart.plotModel(answer({columns: [{name: "temperature", unit: "C", values: [1, 2]}]}), SERIES);
    assert.ok(m.empty);
});

test("no times, no columns, or no answer is empty", function () {
    assert.ok(chart.plotModel({times: [], columns: []}, SERIES).empty);
    assert.ok(chart.plotModel(answer({times: []}), SERIES).empty);
    assert.ok(chart.plotModel(null, SERIES).empty);
    assert.strictEqual(chart.plotModel({times: [1], columns: [{name: "temperature", values: [1]}]}, SERIES).timeZone, null);
});

test("the shape changes with the series, a unit and the zone, and not with the data", function () {
    var a = chart.plotShape(chart.plotModel(answer(), SERIES));
    assert.strictEqual(a, chart.plotShape(chart.plotModel(answer({times: [5, 6, 7]}), SERIES)));
    assert.notStrictEqual(a, chart.plotShape(chart.plotModel(answer({columns: [{name: "temperature", unit: "C", values: [1, 2, 3]}]}), SERIES)));
    assert.notStrictEqual(a, chart.plotShape(chart.plotModel(answer({timeZone: "Asia/Tokyo"}), SERIES)));
});

test("a series is described with its value rounded to a tenth, or a dash for a gap", function () {
    var s = {config: {label: "Temperature"}, unit: "\u00b0C"};
    assert.strictEqual(chart.describeSeries(s, 20.46), "Temperature: 20.5\u00b0C");
    assert.strictEqual(chart.describeSeries(s, null), "Temperature: \u2014");
});

// --- the controller ---

function chartFixture(opts) {
    opts = opts || {};
    var c = fakeClock();
    var f = {c: c, requests: [], hidden: false, calls: []};
    var view = {
        setControls: function (controls) { f.calls.push(["controls", controls]); f.lastControls = controls; },
        busy: function (b) { f.calls.push(["busy", b]); },
        showData: function (model, from, to) { f.calls.push(["data", model, from, to]); },
        showEmpty: function () { f.calls.push(["empty"]); },
        showError: function (text) { f.calls.push(["error", text]); }
    };
    f.chart = new chart.Chart({
        now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, isHidden: function () { return f.hidden; },
        width: function () { return 640; }, view: view,
        request: function (url, cb) { f.requests.push({url: url, cb: cb}); },
        config: {url: "/entity/x/data?source=climate", defaultRange: opts.range || "24h", series: SERIES}
    });
    f.respond = function (i, error, body) { f.requests[i].cb(error, body); };
    f.kinds = function () { return f.calls.map(function (x) { return x[0]; }); };
    return f;
}

test("it asks for the window as soon as it starts, with the points the plot can use", function () {
    var f = chartFixture();
    f.chart.start();
    assert.strictEqual(f.requests.length, 1);
    assert.strictEqual(f.requests[0].url,
        "/entity/x/data?source=climate&from=" + (T0 - DAY) / 1000 + "&to=" + T0 / 1000 + "&maxPoints=640");
    assert.deepStrictEqual(f.calls[1], ["busy", true]);
});

test("an answer is shown with the window it was asked for, and busy ends", function () {
    var f = chartFixture();
    f.chart.start();
    f.respond(0, null, answer());
    var shown = f.calls.filter(function (x) { return x[0] === "data"; })[0];
    assert.strictEqual(shown[2], T0 - DAY);
    assert.strictEqual(shown[3], T0);
    assert.ok(f.calls.some(function (x) { return x[0] === "busy" && x[1] === false; }));
    assert.strictEqual(f.lastControls.timeZone, "America/New_York");
});

test("an answer with no data is the empty state, and an error is shown as it is", function () {
    var f = chartFixture();
    f.chart.start();
    f.respond(0, null, {times: [], columns: []});
    assert.ok(f.kinds().indexOf("empty") >= 0);
    f.chart.load(false);
    f.respond(1, "The server could not be reached.");
    assert.deepStrictEqual(f.calls.filter(function (x) { return x[0] === "error"; })[0], ["error", "The server could not be reached."]);
});

test("an answer to a request that was overtaken is dropped", function () {
    var f = chartFixture();
    f.chart.start();
    f.chart.selectRange("7d");
    f.respond(0, null, answer({times: [1, 2, 3]}));
    assert.ok(f.kinds().indexOf("data") < 0, "the first answer is too late");
    f.respond(1, null, answer());
    assert.strictEqual(f.calls.filter(function (x) { return x[0] === "data"; }).length, 1);
});

test("a window that ends now refreshes every minute, quietly", function () {
    var f = chartFixture();
    f.chart.start();
    f.respond(0, null, answer());
    f.c.advance(MINUTE - 1);
    assert.strictEqual(f.requests.length, 1);
    f.c.advance(1);
    assert.strictEqual(f.requests.length, 2);
    assert.ok(f.requests[1].url.indexOf("to=" + (T0 + MINUTE) / 1000) > 0, "the window has moved on with the clock");
    assert.strictEqual(f.calls.filter(function (x) { return x[0] === "busy" && x[1] === true; }).length, 1, "a refresh does not blank the chart");
    f.respond(1, null, answer());
    f.c.advance(MINUTE);
    assert.strictEqual(f.requests.length, 3);
});

test("the refresh interval follows the range: a minute, 5 minutes, an hour", function () {
    [["24h", MINUTE], ["7d", 5 * MINUTE], ["30d", 60 * MINUTE]].forEach(function (c) {
        var f = chartFixture({range: c[0]});
        f.chart.start();
        f.respond(0, null, answer());
        f.c.advance(c[1] - 1);
        assert.strictEqual(f.requests.length, 1, c[0]);
        f.c.advance(1);
        assert.strictEqual(f.requests.length, 2, c[0]);
    });
});

test("choosing a longer range changes the interval from then on", function () {
    var f = chartFixture();
    f.chart.start();
    f.respond(0, null, answer());
    f.chart.selectRange("7d");
    f.respond(1, null, answer());
    f.c.advance(5 * MINUTE - 1);
    assert.strictEqual(f.requests.length, 2);
    f.c.advance(1);
    assert.strictEqual(f.requests.length, 3);
});

test("a window that ended earlier does not refresh", function () {
    var f = chartFixture();
    f.chart.start();
    f.respond(0, null, answer());
    f.chart.previous();
    f.respond(1, null, answer());
    f.c.advance(10 * MINUTE);
    assert.strictEqual(f.requests.length, 2);
    assert.ok(f.lastControls.canNext && f.lastControls.canNow);
    assert.strictEqual(f.requests[1].url.indexOf("to=" + (T0 - DAY) / 1000) > 0, true);
});

test("a hidden page does not refresh, and does when it is shown again", function () {
    var f = chartFixture();
    f.chart.start();
    f.respond(0, null, answer());
    f.hidden = true;
    f.c.advance(3 * MINUTE);
    assert.strictEqual(f.requests.length, 1);
    f.hidden = false;
    f.c.advance(MINUTE);
    assert.strictEqual(f.requests.length, 2);
});

test("going to now follows the clock again and refreshes", function () {
    var f = chartFixture();
    f.chart.start();
    f.respond(0, null, answer());
    f.chart.previous();
    f.respond(1, null, answer());
    f.chart.goToNow();
    f.respond(2, null, answer());
    assert.ok(!f.lastControls.canNext);
    f.c.advance(MINUTE);
    assert.strictEqual(f.requests.length, 4);
});

test("choosing a range asks for it, ending where the window ends, and marks it active", function () {
    var f = chartFixture();
    f.chart.start();
    f.respond(0, null, answer());
    f.chart.selectRange("30d");
    assert.ok(f.requests[1].url.indexOf("from=" + (T0 - 30 * DAY) / 1000) > 0);
    assert.deepStrictEqual(f.lastControls.ranges.map(function (r) { return r.active; }), [false, false, true]);
});

test("a stopped chart ignores answers and does not refresh", function () {
    var f = chartFixture();
    f.chart.start();
    f.chart.stop();
    f.respond(0, null, answer());
    assert.ok(f.kinds().indexOf("data") < 0);
    f.c.advance(5 * MINUTE);
    assert.strictEqual(f.requests.length, 1);
});

// --- the time, as text ---

function fakeIntl(log, fail) {
    return {DateTimeFormat: function (locale, options) {
        if (fail) { throw new RangeError("Invalid time zone"); }
        log.push(options);
        this.format = function (d) { return "T" + d.getTime() + (options.year ? "Y" : ""); };
    }};
}

test("a window is two times in the zone the server answered with, with the year when it is not this one", function () {
    var log = [];
    var text = chart.formatWindow(T0 - DAY, T0, "America/Denver", fakeIntl(log), T0);
    assert.strictEqual(text, "T" + (T0 - DAY) + " \u2013 T" + T0);
    assert.strictEqual(log[0].timeZone, "America/Denver");
    assert.ok(!log[0].year);
    var old = chart.formatWindow(T0 - 400 * DAY, T0 - 399 * DAY, "America/Denver", fakeIntl([]), T0);
    assert.ok(old.indexOf("Y") > 0);
});

test("a zone the browser does not know, or none, is the browser's own", function () {
    var expected = new Date(T0).toLocaleString();
    assert.strictEqual(chart.formatTime(T0, "Mars/Olympus", fakeIntl([], true), false), expected);
    assert.strictEqual(chart.formatTime(T0, null, fakeIntl([]), false), expected);
    assert.strictEqual(chart.formatTime(T0, "America/Denver", null, false), expected);
});

// --- loading uPlot ---

function fakeDocument() {
    var d = {head: {children: [], appendChild: function (e) { d.head.children.push(e); }}};
    d.createElement = function (tag) { return {tag: tag}; };
    return d;
}

test("uPlot that is already there is used without loading", function () {
    var d = fakeDocument();
    var result = "unset";
    chart.loadUPlot({document: d, global: {uPlot: function () {}}}, function (r) { result = r; });
    assert.strictEqual(result, null);
    assert.strictEqual(d.head.children.length, 0);
});

test("uPlot is loaded from the pinned address, with its hashes, and used once the script has run", function () {
    var d = fakeDocument();
    var g = {};
    var results = [];
    chart.loadUPlot({document: d, global: g}, function (r) { results.push(r); });
    var link = d.head.children[0];
    var script = d.head.children[1];
    assert.strictEqual(link.href, chart.UPLOT.css);
    assert.strictEqual(link.integrity, chart.UPLOT.cssIntegrity);
    assert.strictEqual(script.src, chart.UPLOT.js);
    assert.strictEqual(script.integrity, chart.UPLOT.jsIntegrity);
    assert.strictEqual(script.crossOrigin, "anonymous");
    assert.ok(/uplot@1\.6\.32\//.test(chart.UPLOT.js) && /^sha384-/.test(chart.UPLOT.jsIntegrity), "pinned and checked");
    g.uPlot = function () {};
    script.onload();
    script.onload();
    assert.deepStrictEqual(results, [null], "done is called once");
});

test("a script that loads but does not run, or does not load, is a reason", function () {
    var d = fakeDocument();
    var results = [];
    chart.loadUPlot({document: d, global: {}}, function (r) { results.push(r); });
    d.head.children[1].onload();
    assert.ok(/does not run/.test(results[0]));

    d = fakeDocument();
    results = [];
    chart.loadUPlot({document: d, global: {}}, function (r) { results.push(r); });
    d.head.children[1].onerror();
    d.head.children[1].onload();
    assert.strictEqual(results.length, 1);
    assert.ok(/could not be loaded/.test(results[0]));
});

// --- the page's description of a chart ---

function elementWith(attrs) { return {getAttribute: function (n) { return attrs[n] === undefined ? null : attrs[n]; }}; }

test("a chart's description is read from its element", function () {
    var config = chart.readConfig(elementWith({"data-url": "/e/data?source=climate", "data-series": JSON.stringify(SERIES), "data-default-range": "7d"}));
    assert.strictEqual(config.url, "/e/data?source=climate");
    assert.strictEqual(config.defaultRange, "7d");
    assert.strictEqual(config.series.length, 2);
    assert.strictEqual(chart.readConfig(elementWith({"data-url": "/e", "data-series": JSON.stringify(SERIES)})).defaultRange, "24h");
});

test("an element with no address, no series or series that are not JSON is not a chart", function () {
    assert.strictEqual(chart.readConfig(elementWith({"data-series": JSON.stringify(SERIES)})), null);
    assert.strictEqual(chart.readConfig(elementWith({"data-url": "/e", "data-series": "[]"})), null);
    assert.strictEqual(chart.readConfig(elementWith({"data-url": "/e", "data-series": "{nope"})), null);
    assert.strictEqual(chart.readConfig(elementWith({"data-url": "/e"})), null);
});

// --- uPlot's options ---

function fakeUPlot(withTz) {
    var u = function () {};
    if (withTz) { u.tzDate = function (date, zone) { return {date: date, zone: zone}; }; }
    return u;
}

test("the options have a left and a right axis, a series each, gaps not spanned and the window on the time axis", function () {
    var m = chart.plotModel(answer(), SERIES);
    var bounds = {from: function () { return 1000 * 1000; }, to: function () { return 2000 * 1000; }};
    var o = chart.plotOptions(fakeUPlot(true), m, 640, bounds, {});
    assert.strictEqual(o.width, 640);
    assert.deepStrictEqual(o.axes.map(function (a) { return a.side; }), [undefined, 3, 1]);
    assert.strictEqual(o.series.length, 3);
    assert.deepStrictEqual(o.series.slice(1).map(function (s) { return s.scale; }), ["temperature", "humidity"]);
    assert.ok(o.series.slice(1).every(function (s) { return s.spanGaps === false; }));
    assert.deepStrictEqual(o.scales.x.range(), [1000, 2000]);
    assert.deepStrictEqual(o.axes[1].values(null, [20, null, 21]), ["20\u00b0C", "", "21\u00b0C"]);
    assert.deepStrictEqual(o.axes[2].values(null, [40]), ["40%"]);
});

test("the axes are in the server's zone when uPlot can, and the browser's when it cannot or the server named none", function () {
    var bounds = {from: function () { return 0; }, to: function () { return 1; }};
    var o = chart.plotOptions(fakeUPlot(true), chart.plotModel(answer(), SERIES), 100, bounds, {});
    var made = o.tzDate(5);
    assert.strictEqual(made.zone, "America/New_York");
    assert.strictEqual(made.date.getTime(), 5000);
    assert.strictEqual(chart.plotOptions(fakeUPlot(false), chart.plotModel(answer(), SERIES), 100, bounds, {}).tzDate, undefined);
    assert.strictEqual(chart.plotOptions(fakeUPlot(true), chart.plotModel(answer({timeZone: undefined}), SERIES), 100, bounds, {}).tzDate, undefined);
});

test("a series that two series share a scale with shares its axis, and a filled style fills", function () {
    var shared = [
        {name: "temperature", label: "A", color: "#112233", scale: "temp", axis: "left", style: "area"},
        {name: "humidity", label: "B", color: "#445566", scale: "temp", axis: "left"}
    ];
    var o = chart.plotOptions(fakeUPlot(false), chart.plotModel(answer(), shared), 100, {from: function () { return 0; }, to: function () { return 1; }}, {});
    assert.strictEqual(o.axes.length, 2);
    assert.strictEqual(o.series[1].fill, "#11223326");
    assert.strictEqual(o.series[2].fill, undefined);
});

// --- units and ticks ---

test("a nice step is 1, 2 or 5 times a power of ten, and not less than asked", function () {
    [[0.07, 0.1], [0.1, 0.1], [0.11, 0.2], [0.3, 0.5], [0.6, 1], [1.7, 2], [3, 5], [7, 10], [12, 20], [0, 1]].forEach(function (c) {
        assert.ok(Math.abs(chart.niceStep(c[0]) - c[1]) < 1e-9, c[0] + " -> " + chart.niceStep(c[0]));
    });
});

test("a nice range is 5 equal round steps that cover the values", function () {
    var r = chart.niceRange(20.3, 22.9, 5);
    // 2.6 of span is 0.52 a step, and the next round step up from that is 1.
    assert.deepStrictEqual([r.min, r.max, r.step], [20, 25, 1]);
    r = chart.niceRange(45.6, 50.4, 5);
    assert.deepStrictEqual([r.min, r.max, r.step], [44, 54, 2]);
    r = chart.niceRange(20.1, 22.4, 5);
    assert.deepStrictEqual([r.min, r.max, r.step], [20, 22.5, 0.5]);
    // The values need more than the first step that fits would cover once the start is rounded down.
    r = chart.niceRange(49, 56, 5);
    assert.ok(r.min <= 49 && r.max >= 56 && Math.abs((r.max - r.min) / 5 - r.step) < 1e-9);
});

test("a nice range of one value, or of values that do not span, still has a span", function () {
    var r = chart.niceRange(21, 21, 5);
    assert.ok(r.min <= 21 && r.max >= 21 && r.max > r.min);
    assert.strictEqual(chart.niceRange(NaN, 1, 5), null);
    assert.strictEqual(chart.niceRange(Infinity, Infinity, 5), null);
});

test("every range covers what it was made for", function () {
    for (var i = 0; i < 500; i++) {
        var a = (Math.random() - 0.3) * 120;
        var b = a + Math.random() * 40 * Math.random();
        var r = chart.niceRange(a, b, 5);
        assert.ok(r.min <= a + 1e-9 && r.max >= b - 1e-9, a + " " + b + " " + JSON.stringify(r));
        assert.ok(Math.abs((r.max - r.min) / 5 - r.step) < 1e-6);
    }
});

test("the ticks are 6 evenly spaced positions, ends included, without float dust", function () {
    assert.deepStrictEqual(chart.tickSplits(20, 23, 5), [20, 20.6, 21.2, 21.8, 22.4, 23]);
    assert.deepStrictEqual(chart.tickSplits(0.1, 0.6, 5), [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
});

test("Fahrenheit is 9/5 and 32", function () {
    assert.strictEqual(chart.toFahrenheit(0), 32);
    assert.strictEqual(chart.toFahrenheit(100), 212);
    assert.ok(Math.abs(chart.toFahrenheit(-40) + 40) < 1e-9);
});

var CONVERT_SERIES = [
    {name: "temperature", label: "Temperature", color: "#1c7ed6", axis: "left", convert: "temperature"},
    {name: "humidity", label: "Humidity", color: "#e8590c", axis: "right"}
];

test("Fahrenheit converts only the series that say so, keeps gaps and changes the unit", function () {
    var m = chart.plotModel(answer(), CONVERT_SERIES);
    var f = chart.applyUnits(m, "F");
    assert.deepStrictEqual(f.data[1], [68, null, 69.8]);
    assert.deepStrictEqual(f.data[2], [40, 41, null]);
    assert.deepStrictEqual(f.series.map(function (s) { return s.unit; }), ["\u00b0F", "%"]);
    assert.deepStrictEqual(m.data[1], [20, null, 21], "the model that was given is not changed");
    var c = chart.applyUnits(m, "C");
    assert.deepStrictEqual(c.data[1], [20, null, 21]);
    assert.strictEqual(c.series[0].unit, "\u00b0C");
});

test("each scale has a range of five round steps, and the axes have as many ticks", function () {
    var f = chart.applyUnits(chart.plotModel(answer(), CONVERT_SERIES), "F");
    ["temperature", "humidity"].forEach(function (name) {
        var r = f.ranges[name];
        var splits = chart.tickSplits(r.min, r.max, chart.TICK_INTERVALS);
        assert.strictEqual(splits.length, 6);
        assert.ok(f.data[name === "temperature" ? 1 : 2].every(function (v) { return v === null || (v >= r.min && v <= r.max); }));
    });
    var o = chart.plotOptions(fakeUPlot(false), f, 640, {from: function () { return 0; }, to: function () { return 1; }}, {});
    var left = o.axes[1].splits(null, 1, f.ranges.temperature.min, f.ranges.temperature.max);
    var right = o.axes[2].splits(null, 2, f.ranges.humidity.min, f.ranges.humidity.max);
    assert.strictEqual(left.length, right.length, "the same number of ticks, so the same lines");
    assert.deepStrictEqual(o.scales.temperature.range(null, 0, 1), [f.ranges.temperature.min, f.ranges.temperature.max]);
    assert.strictEqual(o.axes[2].grid.show, false);
    assert.strictEqual(o.axes[1].grid.show, true);
});

test("a scale with no values takes uPlot's own range", function () {
    var m = chart.applyUnits(chart.plotModel(answer({columns: [
        {name: "temperature", unit: "C", values: [null, null, null]}]}), CONVERT_SERIES), "F");
    assert.strictEqual(m.ranges.temperature, undefined);
    var o = chart.plotOptions(fakeUPlot(false), m, 640, {from: function () { return 0; }, to: function () { return 1; }}, {});
    assert.deepStrictEqual(o.scales.temperature.range(null, null, null), [0, 1]);
    assert.deepStrictEqual(o.scales.temperature.range(null, 3, 4), [3, 4]);
});

test("only a chart with a convertible series has unit links", function () {
    assert.ok(chart.hasConvertible(CONVERT_SERIES));
    assert.ok(!chart.hasConvertible(SERIES));
});

// A view with just enough of a page to build and draw, and a uPlot that records what it was given.
function fakeElement(tag) {
    var e = {tag: tag, children: [], style: {}, attributes: {}, listeners: {}, className: "", textContent: ""};
    e.appendChild = function (c) { e.children.push(c); return c; };
    e.addEventListener = function (name, fn) { e.listeners[name] = fn; };
    e.setAttribute = function (n, v) { e.attributes[n] = v; };
    e.removeAttribute = function (n) { delete e.attributes[n]; };
    e.click = function () { var prevented = false; e.listeners.click({preventDefault: function () { prevented = true; }}); return prevented; };
    e.clientWidth = 640;
    return e;
}

function viewFixture(storage) {
    var plots = [];
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; }};
    var UPlot = function (options, data) {
        var self = this;
        plots.push({options: options, data: data, setData: []});
        this.over = fakeElement("div");
        this.destroy = function () { plots.destroyed = (plots.destroyed || 0) + 1; };
        this.setData = function (d) { plots[plots.length - 1].setData.push(d); };
        this.setSize = function () {};
        self.cursor = {};
    };
    UPlot.tzDate = function (d, zone) { return {d: d, zone: zone}; };
    var root = fakeElement("div");
    var view = new chart.DomView({document: doc, global: {uPlot: UPlot}, intl: null, now: function () { return T0; }, storage: storage || null},
        root, {url: "/x", defaultRange: "24h", series: CONVERT_SERIES});
    view.chart = {};
    return {view: view, plots: plots};
}

function memoryStorage(initial) {
    var data = {};
    if (initial) { data[chart.UNIT_KEY] = initial; }
    return {getItem: function (k) { return k in data ? data[k] : null; }, setItem: function (k, v) { data[k] = v; }, data: data};
}

test("temperatures are shown in Celsius until the browser chooses otherwise", function () {
    var f = viewFixture(memoryStorage());
    f.view.showData(chart.plotModel(answer(), CONVERT_SERIES), T0 - DAY, T0);
    assert.deepStrictEqual(f.plots[0].data[1], [20, null, 21]);
    assert.ok(!f.view.unitLinks.C.available && f.view.unitLinks.F.available, "Celsius is shown, and Fahrenheit is the link");
});

test("the links switch the unit, redraws the data that is shown, and keeps the choice", function () {
    var storage = memoryStorage();
    var f = viewFixture(storage);
    f.view.showData(chart.plotModel(answer(), CONVERT_SERIES), T0 - DAY, T0);
    f.view.unitLinks.F.click();
    assert.ok(f.view.unitLinks.C.available && !f.view.unitLinks.F.available);
    assert.strictEqual(storage.data[chart.UNIT_KEY], "F");
    // The unit is part of the plot's shape, so the plot is built again, with the Fahrenheit data.
    assert.strictEqual(f.plots.length, 2);
    assert.deepStrictEqual(f.plots[1].data[1], [68, null, 69.8]);
    f.view.unitLinks.C.click();
    assert.deepStrictEqual(f.plots[2].data[1], [20, null, 21]);
    assert.strictEqual(storage.data[chart.UNIT_KEY], "C");
});

test("a browser that chose Fahrenheit gets it, and storage that throws is not a problem", function () {
    var f = viewFixture(memoryStorage("F"));
    f.view.showData(chart.plotModel(answer(), CONVERT_SERIES), T0 - DAY, T0);
    assert.deepStrictEqual(f.plots[0].data[1], [68, null, 69.8]);

    var broken = {getItem: function () { throw new Error("no"); }, setItem: function () { throw new Error("no"); }};
    var g = viewFixture(broken);
    g.view.showData(chart.plotModel(answer(), CONVERT_SERIES), T0 - DAY, T0);
    assert.deepStrictEqual(g.plots[0].data[1], [20, null, 21], "Celsius when it cannot be read");
    g.view.unitLinks.F.click();
    assert.deepStrictEqual(g.plots[1].data[1], [68, null, 69.8], "and the link works when it cannot be kept");
});

test("new data in the same unit updates the plot, and its ranges follow the new data", function () {
    var f = viewFixture(memoryStorage());
    f.view.showData(chart.plotModel(answer(), CONVERT_SERIES), T0 - DAY, T0);
    var before = f.plots[0].options.scales.temperature.range(null, 0, 1);
    f.view.showData(chart.plotModel(answer({columns: [
        {name: "temperature", unit: "C", values: [30, 31, 32]}, {name: "humidity", unit: "%", values: [40, 41, 42]}]}), CONVERT_SERIES), T0 - DAY, T0);
    assert.strictEqual(f.plots.length, 1, "the same plot");
    assert.strictEqual(f.plots[0].setData.length, 1);
    var after = f.plots[0].options.scales.temperature.range(null, 0, 1);
    assert.notDeepStrictEqual(after, before);
    assert.ok(after[0] <= 30 && after[1] >= 32);
});

test("a chart with nothing to convert has no unit links", function () {
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; }};
    var view = new chart.DomView({document: doc, global: {}, intl: null, now: function () { return T0; }, storage: null},
        fakeElement("div"), {url: "/x", defaultRange: "24h", series: SERIES});
    assert.strictEqual(view.unitLinks, undefined);
});

// --- links ---

function controlsFor(f, overrides) {
    var c = {ranges: [{key: "24h", active: true}, {key: "7d", active: false}, {key: "30d", active: false}],
        canNext: false, canNow: false, from: T0 - DAY, to: T0, timeZone: null};
    for (var k in overrides) { c[k] = overrides[k]; }
    f.view.setControls(c);
}

test("the toolbar is plain links, not buttons", function () {
    var f = viewFixture(memoryStorage());
    var tags = f.view.toolbar.children.map(function (c) { return c.tag; });
    assert.ok(tags.length >= 8 && tags.every(function (t) { return t === "a"; }), tags.join());
});

test("a link that is available has an address and does its thing, and the press does not follow the address", function () {
    var f = viewFixture(memoryStorage());
    var calls = [];
    f.view.chart = {previous: function () { calls.push("previous"); }, selectRange: function (k) { calls.push(k); }};
    controlsFor(f, {});
    assert.strictEqual(f.view.previousLink.attributes.href, "#");
    assert.strictEqual(f.view.previousLink.click(), true, "the browser is told not to follow it");
    f.view.rangeLinks["7d"].click();
    assert.deepStrictEqual(calls, ["previous", "7d"]);
});

test("what is not available keeps its text, loses its link and does nothing when pressed", function () {
    var f = viewFixture(memoryStorage());
    var calls = [];
    f.view.chart = {next: function () { calls.push("next"); }, goToNow: function () { calls.push("now"); },
        selectRange: function (k) { calls.push(k); }};
    controlsFor(f, {});
    // Viewing current data: there is no next, now is where it is, and the range that is shown is text.
    [f.view.nextLink, f.view.nowLink, f.view.rangeLinks["24h"]].forEach(function (link) {
        assert.strictEqual(link.attributes.href, undefined);
        assert.strictEqual(link.attributes["aria-disabled"], "true");
        assert.ok(/unavailable/.test(link.className));
        link.click();
    });
    assert.deepStrictEqual(calls, []);
    assert.strictEqual(f.view.nextLink.children[0].text, "Next \u203a", "the text stays");
    assert.strictEqual(f.view.rangeLinks["7d"].attributes.href, "#");
});

test("going back makes next and now links, and a longer range makes the shorter one a link", function () {
    var f = viewFixture(memoryStorage());
    controlsFor(f, {canNext: true, canNow: true, ranges: [{key: "24h", active: false}, {key: "7d", active: true}, {key: "30d", active: false}]});
    assert.strictEqual(f.view.nextLink.attributes.href, "#");
    assert.strictEqual(f.view.nowLink.attributes.href, "#");
    assert.strictEqual(f.view.rangeLinks["24h"].attributes.href, "#");
    assert.strictEqual(f.view.rangeLinks["7d"].attributes.href, undefined);
});

test("the script is plain ES5", function () {
    var src = require("fs").readFileSync(require("path").join(__dirname, "../content/static/js/chart.js"), "utf8");
    var code = src.split("\n").filter(function (l) { return !/^\s*(\/\/|\*|\/\*)/.test(l); }).join("\n");
    [/=>/, /\bconst\b/, /\blet\b/, /\basync\b/, /\bawait\b/, /\bclass\s+\w+/, /`/, /\bnew Map\b/, /\.remove\(\)/, /\bSymbol\b/, /\bfetch\(/].forEach(function (re) {
        assert.ok(!re.test(code), "uses " + re);
    });
});

var failed = 0;
(function run(i) {
    if (i === tests.length) {
        console.log(failed ? failed + " failed" : "ok (" + tests.length + ")");
        process.exit(failed ? 1 : 0);
    }
    var result;
    try { result = tests[i][1](); } catch (e) { result = Promise.reject(e); }
    Promise.resolve(result).then(function () { run(i + 1); }, function (e) {
        failed++; console.log("FAIL " + tests[i][0] + ": " + (e && e.message)); run(i + 1);
    });
})(0);
