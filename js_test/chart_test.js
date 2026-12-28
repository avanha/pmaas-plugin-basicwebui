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

// --- the charts of a page ---

function memoryStorage(initial) {
    var data = {};
    if (initial) { data[chart.UNIT_KEY] = initial; }
    return {getItem: function (k) { return k in data ? data[k] : null; }, setItem: function (k, v) { data[k] = v; }, data: data};
}

// A group of charts with fakes for the clock, the requests, the toolbar and each chart's view.
function groupFixture(opts) {
    opts = opts || {};
    var c = fakeClock();
    var f = {c: c, requests: [], hidden: false, views: [], storage: opts.storage || memoryStorage(), toolbarUnits: []};
    f.group = new chart.ChartGroup({now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, isHidden: function () { return f.hidden; },
        defaultRange: opts.range || "24h", storage: f.storage});
    f.group.toolbar = {
        setControls: function (controls) { f.lastControls = controls; },
        setUnit: function (unit) { f.toolbarUnits.push(unit); }
    };
    f.charts = [];
    for (var i = 0; i < (opts.charts || 1); i++) {
        (function (index) {
            var view = {calls: [], units: []};
            ["busy", "showData", "showEmpty", "showError"].forEach(function (name) {
                view[name] = function () { view.calls.push([name].concat([].slice.call(arguments))); };
            });
            view.setUnit = function (unit) { view.units.push(unit); };
            view.kinds = function () { return view.calls.map(function (x) { return x[0]; }); };
            var one = new chart.Chart({
                request: function (url, cb) { f.requests.push({url: url, cb: cb, chart: index}); },
                width: function () { return 640; }, view: view, window: f.group.window,
                config: {url: "/entity/x/data?source=s" + index, series: SERIES}
            });
            f.views.push(view);
            f.charts.push(one);
            f.group.add(one);
        })(i);
    }
    f.respond = function (i, error, body) { f.requests[i].cb(error, body); };
    return f;
}

test("every chart asks for the window as soon as the group starts, with the points the plot can use", function () {
    var f = groupFixture({charts: 2});
    f.group.start();
    assert.strictEqual(f.requests.length, 2);
    assert.strictEqual(f.requests[0].url,
        "/entity/x/data?source=s0&from=" + (T0 - DAY) / 1000 + "&to=" + T0 / 1000 + "&maxPoints=640");
    assert.strictEqual(f.requests[1].url,
        "/entity/x/data?source=s1&from=" + (T0 - DAY) / 1000 + "&to=" + T0 / 1000 + "&maxPoints=640");
    assert.deepStrictEqual(f.views[0].calls[0], ["busy", true]);
});

test("an answer is shown with the window it was asked for, busy ends, and the controls get the zone", function () {
    var f = groupFixture();
    f.group.start();
    f.respond(0, null, answer());
    var shown = f.views[0].calls.filter(function (x) { return x[0] === "showData"; })[0];
    assert.strictEqual(shown[2], T0 - DAY);
    assert.strictEqual(shown[3], T0);
    assert.ok(f.views[0].calls.some(function (x) { return x[0] === "busy" && x[1] === false; }));
    assert.strictEqual(f.lastControls.timeZone, "America/New_York");
});

test("an answer with no data is the empty state, and an error is shown as it is", function () {
    var f = groupFixture();
    f.group.start();
    f.respond(0, null, {times: [], columns: []});
    assert.ok(f.views[0].kinds().indexOf("showEmpty") >= 0);
    f.group.reload(false);
    f.respond(1, "The server could not be reached.");
    assert.deepStrictEqual(f.views[0].calls.filter(function (x) { return x[0] === "showError"; })[0], ["showError", "The server could not be reached."]);
});

test("an answer to a request that was overtaken is dropped", function () {
    var f = groupFixture();
    f.group.start();
    f.group.selectRange("7d");
    f.respond(0, null, answer({times: [1, 2, 3]}));
    assert.ok(f.views[0].kinds().indexOf("showData") < 0, "the first answer is too late");
    f.respond(1, null, answer());
    assert.strictEqual(f.views[0].calls.filter(function (x) { return x[0] === "showData"; }).length, 1);
});

test("a window that ends now refreshes every minute, quietly", function () {
    var f = groupFixture();
    f.group.start();
    f.respond(0, null, answer());
    f.c.advance(MINUTE - 1);
    assert.strictEqual(f.requests.length, 1);
    f.c.advance(1);
    assert.strictEqual(f.requests.length, 2);
    assert.ok(f.requests[1].url.indexOf("to=" + (T0 + MINUTE) / 1000) > 0, "the window has moved on with the clock");
    assert.strictEqual(f.views[0].calls.filter(function (x) { return x[0] === "busy" && x[1] === true; }).length, 1, "a refresh does not blank the chart");
    f.respond(1, null, answer());
    f.c.advance(MINUTE);
    assert.strictEqual(f.requests.length, 3);
});

test("the refresh interval follows the range: a minute, 5 minutes, an hour", function () {
    [["24h", MINUTE], ["7d", 5 * MINUTE], ["30d", 60 * MINUTE]].forEach(function (c) {
        var f = groupFixture({range: c[0]});
        f.group.start();
        f.respond(0, null, answer());
        f.c.advance(c[1] - 1);
        assert.strictEqual(f.requests.length, 1, c[0]);
        f.c.advance(1);
        assert.strictEqual(f.requests.length, 2, c[0]);
    });
});

test("choosing a longer range changes the interval from then on", function () {
    var f = groupFixture();
    f.group.start();
    f.respond(0, null, answer());
    f.group.selectRange("7d");
    f.respond(1, null, answer());
    f.c.advance(5 * MINUTE - 1);
    assert.strictEqual(f.requests.length, 2);
    f.c.advance(1);
    assert.strictEqual(f.requests.length, 3);
});

test("a window that ended earlier does not refresh", function () {
    var f = groupFixture();
    f.group.start();
    f.respond(0, null, answer());
    f.group.previous();
    f.respond(1, null, answer());
    f.c.advance(10 * MINUTE);
    assert.strictEqual(f.requests.length, 2);
    assert.ok(f.lastControls.canNext && f.lastControls.canNow);
    assert.strictEqual(f.requests[1].url.indexOf("to=" + (T0 - DAY) / 1000) > 0, true);
});

test("a hidden page does not refresh, and does when it is shown again", function () {
    var f = groupFixture();
    f.group.start();
    f.respond(0, null, answer());
    f.hidden = true;
    f.c.advance(3 * MINUTE);
    assert.strictEqual(f.requests.length, 1);
    f.hidden = false;
    f.c.advance(MINUTE);
    assert.strictEqual(f.requests.length, 2);
});

test("going to now follows the clock again and refreshes", function () {
    var f = groupFixture();
    f.group.start();
    f.respond(0, null, answer());
    f.group.previous();
    f.respond(1, null, answer());
    f.group.goToNow();
    f.respond(2, null, answer());
    assert.ok(!f.lastControls.canNext);
    f.c.advance(MINUTE);
    assert.strictEqual(f.requests.length, 4);
});

test("choosing a range asks for it, ending where the window ends, and marks it active", function () {
    var f = groupFixture();
    f.group.start();
    f.respond(0, null, answer());
    f.group.selectRange("30d");
    assert.ok(f.requests[1].url.indexOf("from=" + (T0 - 30 * DAY) / 1000) > 0);
    assert.deepStrictEqual(f.lastControls.ranges.map(function (r) { return r.active; }), [false, false, true]);
});

test("a stopped group ignores answers and does not refresh", function () {
    var f = groupFixture();
    f.group.start();
    f.group.stop();
    f.respond(0, null, answer());
    assert.ok(f.views[0].kinds().indexOf("showData") < 0);
    f.c.advance(5 * MINUTE);
    assert.strictEqual(f.requests.length, 1);
});

test("the charts of a page show one window: moving it loads every chart with the same times", function () {
    var f = groupFixture({charts: 3});
    f.group.start();
    f.requests.forEach(function (r, i) { f.respond(i, null, answer()); });
    f.group.previous();
    assert.strictEqual(f.requests.length, 6);
    var windows = f.requests.slice(3).map(function (r) { return r.url.replace(/^.*?&from=/, ""); });
    assert.strictEqual(windows[0], windows[1]);
    assert.strictEqual(windows[1], windows[2]);
    assert.ok(f.requests[3].url.indexOf("to=" + (T0 - DAY) / 1000) > 0);
    f.group.selectRange("7d");
    assert.strictEqual(f.requests.length, 9);
    assert.ok(f.requests.slice(6).every(function (r) { return r.url.indexOf("from=" + (T0 - DAY - 7 * DAY) / 1000) > 0; }));
});

test("the refresh is set once every chart has answered, and a chart that failed counts as answered", function () {
    var f = groupFixture({charts: 2});
    f.group.start();
    f.respond(0, null, answer());
    f.c.advance(5 * MINUTE);
    assert.strictEqual(f.requests.length, 2, "one chart is still waiting, so there is no refresh");
    f.respond(1, "The server could not be reached.");
    f.c.advance(MINUTE);
    assert.strictEqual(f.requests.length, 4, "both are asked again");
});

test("the answers of a reload that was overtaken do not set a refresh", function () {
    var f = groupFixture({charts: 2});
    f.group.start();
    f.group.selectRange("7d");
    f.respond(0, null, answer());
    f.respond(1, null, answer());
    f.c.advance(MINUTE * 4);
    assert.strictEqual(f.requests.length, 4, "nothing refreshed yet");
    f.respond(2, null, answer());
    f.respond(3, null, answer());
    f.c.advance(5 * MINUTE);
    assert.strictEqual(f.requests.length, 6, "refreshed once, at the 7 day interval");
});

test("the controls get the zone of the first chart that has one", function () {
    var f = groupFixture({charts: 2});
    f.group.start();
    f.respond(1, null, answer({timeZone: "Asia/Tokyo"}));
    assert.strictEqual(f.lastControls.timeZone, null, "chart 1 answered, and it is not the only one waited for");
    f.respond(0, null, answer());
    assert.strictEqual(f.lastControls.timeZone, "America/New_York");
});

test("the unit is Celsius until the browser chooses, and Fahrenheit if it did", function () {
    assert.strictEqual(groupFixture().group.unit, "C");
    assert.strictEqual(groupFixture({storage: memoryStorage("F")}).group.unit, "F");
    var broken = {getItem: function () { throw new Error("no"); }, setItem: function () { throw new Error("no"); }};
    assert.strictEqual(groupFixture({storage: broken}).group.unit, "C");
});

test("choosing a unit shows it in every chart and the controls, and keeps the choice", function () {
    var f = groupFixture({charts: 2});
    f.group.setUnit("F");
    assert.deepStrictEqual(f.views.map(function (v) { return v.units; }), [["F"], ["F"]]);
    assert.deepStrictEqual(f.toolbarUnits, ["F"]);
    assert.strictEqual(f.storage.data[chart.UNIT_KEY], "F");
    f.group.setUnit("F");
    assert.deepStrictEqual(f.toolbarUnits, ["F"], "the unit that is shown is not a change");
    f.group.setUnit("C");
    assert.strictEqual(f.storage.data[chart.UNIT_KEY], "C");
    assert.deepStrictEqual(f.views[1].units, ["F", "C"]);
});

test("a unit can be chosen when the browser cannot keep it", function () {
    var broken = {getItem: function () { return null; }, setItem: function () { throw new Error("no"); }};
    var f = groupFixture({storage: broken});
    f.group.setUnit("F");
    assert.strictEqual(f.group.unit, "F");
    assert.deepStrictEqual(f.views[0].units, ["F"]);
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

// --- the library ---

test("uPlot is usable when the page's script defined it, and a reason is given when it did not", function () {
    assert.strictEqual(chart.libraryProblem({uPlot: function () {}}), null);
    assert.ok(/does not run/.test(chart.libraryProblem({})));
    assert.ok(/does not run/.test(chart.libraryProblem({uPlot: {}})));
});

test("start says why when the library is missing, and does not ask for data", function () {
    var root = fakeElement("div");
    root.getAttribute = function (n) { return {"data-url": "/x", "data-series": JSON.stringify(SERIES)}[n] || null; };
    var requests = 0;
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; },
        querySelectorAll: function (selector) { return selector === ".pmaas-chart" ? [root] : []; }};
    var charts = chart.start({document: doc, global: {}, intl: null, storage: null, now: function () { return T0; },
        request: function () { requests++; }, onResize: function () { assert.fail("nothing to resize"); }});
    assert.strictEqual(charts.length, 0);
    assert.strictEqual(requests, 0);
    var message = root.children.filter(function (c) { return /chart-message/.test(c.className); })[0];
    assert.ok(/does not run in this browser/.test(message.textContent), message.textContent);
    assert.ok(!/JSON/.test(message.textContent), "no link to data that nobody can read");
});

test("a library that is there but fails to draw is said, with what it said, and the chart goes on", function () {
    var f = viewFixture(memoryStorage());
    f.view.env.global.uPlot = function () { throw new TypeError("undefined is not a function"); };
    f.view.showData(chart.plotModel(answer(), CONVERT_SERIES), T0 - DAY, T0);
    assert.ok(/could not be drawn in this browser \(undefined is not a function\)/.test(f.view.message.textContent), f.view.message.textContent);
    assert.strictEqual(f.view.plot, null);
    assert.strictEqual(f.view.surface.style.display, "none");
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

// A page with just enough in it to build and draw, and a uPlot that records what it was given.
function fakeElement(tag) {
    var e = {tag: tag, children: [], style: {}, attributes: {}, listeners: {}, className: "", textContent: ""};
    e.appendChild = function (c) { c.parentNode = e; e.children.push(c); return c; };
    e.insertBefore = function (c, before) {
        c.parentNode = e;
        var at = e.children.indexOf(before);
        e.children.splice(at < 0 ? e.children.length : at, 0, c);
        return c;
    };
    e.addEventListener = function (name, fn) { e.listeners[name] = fn; };
    e.setAttribute = function (n, v) { e.attributes[n] = v; };
    e.getAttribute = function (n) { return n in e.attributes ? e.attributes[n] : null; };
    e.removeAttribute = function (n) { delete e.attributes[n]; };
    e.click = function () { var prevented = false; e.listeners.click({preventDefault: function () { prevented = true; }}); return prevented; };
    e.clientWidth = 640;
    e.replaceChild = function (fresh, old) { fresh.parentNode = e; e.children[e.children.indexOf(old)] = fresh; return old; };
    // Just the selectors the script uses: "[data-x]", "[data-x=\"y\"]" and ".class".
    e.querySelectorAll = function (selector) {
        var found = [];
        var attribute = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
        (function walk(node) {
            (node.children || []).forEach(function (child) {
                var matches = false;
                if (attribute) {
                    matches = child.attributes && attribute[1] in child.attributes && (attribute[2] === undefined || child.attributes[attribute[1]] === attribute[2]);
                } else if (selector.charAt(0) === ".") {
                    matches = (" " + (child.className || "") + " ").indexOf(" " + selector.slice(1) + " ") >= 0;
                }
                if (matches) { found.push(child); }
                walk(child);
            });
        })(e);
        return found;
    };
    return e;
}

function fakeUPlotClass(plots) {
    var UPlot = function (options, data) {
        plots.push({options: options, data: data, setData: []});
        this.over = fakeElement("div");
        this.destroy = function () { plots.destroyed = (plots.destroyed || 0) + 1; };
        this.setData = function (d) { plots[plots.length - 1].setData.push(d); };
        this.setSize = function () {};
        this.cursor = {};
    };
    UPlot.tzDate = function (d, zone) { return {d: d, zone: zone}; };
    return UPlot;
}

function viewFixture(unit, series) {
    var plots = [];
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; }};
    var view = new chart.DomView({document: doc, global: {uPlot: fakeUPlotClass(plots)}, intl: null, now: function () { return T0; }},
        fakeElement("div"), {url: "/x", defaultRange: "24h", series: series || CONVERT_SERIES}, unit);
    return {view: view, plots: plots};
}

test("a chart shows temperatures in Celsius, or in the unit it was made with", function () {
    var f = viewFixture();
    f.view.showData(chart.plotModel(answer(), CONVERT_SERIES), T0 - DAY, T0);
    assert.deepStrictEqual(f.plots[0].data[1], [20, null, 21]);
    var g = viewFixture("F");
    g.view.showData(chart.plotModel(answer(), CONVERT_SERIES), T0 - DAY, T0);
    assert.deepStrictEqual(g.plots[0].data[1], [68, null, 69.8]);
});

test("changing the unit draws the data that is shown again, in the new unit", function () {
    var f = viewFixture("C");
    f.view.showData(chart.plotModel(answer(), CONVERT_SERIES), T0 - DAY, T0);
    f.view.setUnit("F");
    // The unit is part of the plot's shape, so the plot is built again, with the Fahrenheit data.
    assert.strictEqual(f.plots.length, 2);
    assert.deepStrictEqual(f.plots[1].data[1], [68, null, 69.8]);
    f.view.setUnit("F");
    assert.strictEqual(f.plots.length, 2, "the same unit is not a change");
    f.view.setUnit("C");
    assert.deepStrictEqual(f.plots[2].data[1], [20, null, 21]);
});

test("a unit chosen before there is data is used when there is", function () {
    var f = viewFixture("C");
    f.view.setUnit("F");
    assert.strictEqual(f.plots.length, 0);
    f.view.showData(chart.plotModel(answer(), CONVERT_SERIES), T0 - DAY, T0);
    assert.deepStrictEqual(f.plots[0].data[1], [68, null, 69.8]);
});

test("new data in the same unit updates the plot, and its ranges follow the new data", function () {
    var f = viewFixture("C");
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

test("a chart has no controls of its own", function () {
    var f = viewFixture();
    var tags = [];
    (function walk(e) { tags.push(e.tag); (e.children || []).forEach(walk); })(f.view.root);
    assert.ok(tags.indexOf("a") < 0 && tags.indexOf("button") < 0, tags.join());
});

// --- the controls ---

function toolbarFixture(convertible, unit) {
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; }};
    var calls = [];
    var group = {};
    ["previous", "next", "goToNow", "selectRange", "setUnit"].forEach(function (name) {
        group[name] = function (arg) { calls.push(arg === undefined ? name : name + ":" + arg); };
    });
    var root = fakeElement("div");
    var toolbar = new chart.Toolbar({document: doc, intl: null, now: function () { return T0; }}, root, {convertible: convertible, unit: unit || "C"});
    toolbar.group = group;
    return {toolbar: toolbar, calls: calls, root: root};
}

function controlsFor(f, overrides) {
    var c = {ranges: [{key: "24h", active: true}, {key: "7d", active: false}, {key: "30d", active: false}],
        canNext: false, canNow: false, from: T0 - DAY, to: T0, timeZone: null};
    for (var k in overrides) { c[k] = overrides[k]; }
    f.toolbar.setControls(c);
}

test("the controls are plain links, not buttons", function () {
    var f = toolbarFixture(true);
    var tags = f.toolbar.bar.children.map(function (c) { return c.tag; });
    assert.ok(tags.length >= 8 && tags.every(function (t) { return t === "a"; }), tags.join());
});

test("a link that is available has an address and does its thing, and the press does not follow the address", function () {
    var f = toolbarFixture(false);
    controlsFor(f, {});
    assert.strictEqual(f.toolbar.previousLink.attributes.href, "#");
    assert.strictEqual(f.toolbar.previousLink.click(), true, "the browser is told not to follow it");
    f.toolbar.rangeLinks["7d"].click();
    assert.deepStrictEqual(f.calls, ["previous", "selectRange:7d"]);
});

test("what is not available keeps its text, loses its link and does nothing when pressed", function () {
    var f = toolbarFixture(false);
    controlsFor(f, {});
    // Viewing current data: there is no next, now is where it is, and the range that is shown is text.
    [f.toolbar.nextLink, f.toolbar.nowLink, f.toolbar.rangeLinks["24h"]].forEach(function (link) {
        assert.strictEqual(link.attributes.href, undefined);
        assert.strictEqual(link.attributes["aria-disabled"], "true");
        assert.ok(/unavailable/.test(link.className));
        link.click();
    });
    assert.deepStrictEqual(f.calls, []);
    assert.strictEqual(f.toolbar.nextLink.children[0].text, "Next \u203a", "the text stays");
    assert.strictEqual(f.toolbar.rangeLinks["7d"].attributes.href, "#");
});

test("going back makes next and now links, and a longer range makes the shorter one a link", function () {
    var f = toolbarFixture(false);
    controlsFor(f, {canNext: true, canNow: true, ranges: [{key: "24h", active: false}, {key: "7d", active: true}, {key: "30d", active: false}]});
    assert.strictEqual(f.toolbar.nextLink.attributes.href, "#");
    assert.strictEqual(f.toolbar.nowLink.attributes.href, "#");
    assert.strictEqual(f.toolbar.rangeLinks["24h"].attributes.href, "#");
    assert.strictEqual(f.toolbar.rangeLinks["7d"].attributes.href, undefined);
});

test("both units are shown, and the one in use is text and the other the link", function () {
    var f = toolbarFixture(true, "C");
    assert.ok(!f.toolbar.unitLinks.C.available && f.toolbar.unitLinks.F.available);
    assert.strictEqual(f.toolbar.unitLinks.F.attributes.href, "#");
    assert.strictEqual(f.toolbar.unitLinks.C.attributes.href, undefined);
    f.toolbar.unitLinks.C.click();
    assert.deepStrictEqual(f.calls, [], "the unit in use does nothing");
    f.toolbar.unitLinks.F.click();
    assert.deepStrictEqual(f.calls, ["setUnit:F"]);
    f.toolbar.setUnit("F");
    assert.ok(f.toolbar.unitLinks.C.available && !f.toolbar.unitLinks.F.available);
    assert.strictEqual(toolbarFixture(true, "F").toolbar.unitLinks.F.available, false);
});

test("there are no unit links when nothing on the page has a temperature to convert", function () {
    var f = toolbarFixture(false);
    assert.strictEqual(f.toolbar.unitLinks, null);
    f.toolbar.setUnit("F");
});

test("the window is shown as text", function () {
    var f = toolbarFixture(false);
    controlsFor(f, {});
    assert.strictEqual(f.toolbar.label.textContent, chart.formatWindow(T0 - DAY, T0, null, null, T0));
});

// --- the page ---

function pageFixture(opts) {
    opts = opts || {};
    var plots = [];
    var requests = [];
    var parent = fakeElement("div");
    var charts = [];
    for (var i = 0; i < (opts.charts === undefined ? 2 : opts.charts); i++) {
        var element = fakeElement("div");
        element.attributes = {"data-url": "/entity/x/data?source=s" + i, "data-series": JSON.stringify(opts.series || CONVERT_SERIES), "data-default-range": "7d"};
        parent.appendChild(element);
        charts.push(element);
    }
    (opts.extraCharts || []).forEach(function (element) { charts.push(element); });
    var controls = opts.controls ? fakeElement("div") : null;
    var doc = {
        createElement: fakeElement, createTextNode: function (t) { return {text: t}; },
        querySelectorAll: function (selector) { return selector === ".pmaas-chart" ? charts : (opts.panels || {})[selector] || []; },
        querySelector: function (selector) { return selector === ".pmaas-chart-controls" ? controls : null; }
    };
    var clock = fakeClock();
    var resizes = [];
    var started = chart.start({document: doc, global: {uPlot: fakeUPlotClass(plots)}, intl: null, storage: opts.storage || memoryStorage(),
        now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, isHidden: function () { return false; },
        request: function (url, cb) { requests.push({url: url, cb: cb}); }, onResize: function (fn) { resizes.push(fn); }});
    return {started: started, requests: requests, charts: charts, parent: parent, controls: controls, plots: plots, clock: clock, resizes: resizes};
}

test("a page's charts get one set of controls, put before the first chart, and each asks for its own data", function () {
    var f = pageFixture();
    assert.strictEqual(f.started.length, 2);
    assert.strictEqual(f.parent.children.length, 3, "the controls were added");
    assert.strictEqual(f.parent.children[0].className, "pmaas-chart-controls");
    assert.strictEqual(f.parent.children[1], f.charts[0]);
    assert.strictEqual(f.requests.length, 2);
    assert.ok(f.requests[0].url.indexOf("source=s0") > 0 && f.requests[1].url.indexOf("source=s1") > 0);
    assert.strictEqual(f.parent.children[0].children.length, 2, "one toolbar and one label, not one for each chart");
    assert.strictEqual(f.resizes.length, 1);
});

test("the default range is the first chart's, and both charts show it", function () {
    var f = pageFixture();
    var from = function (r) { return /from=(\d+)/.exec(r.url)[1]; };
    assert.strictEqual(from(f.requests[0]), from(f.requests[1]));
    assert.strictEqual(Number(from(f.requests[0])), (T0 - 7 * DAY) / 1000 | 0, "7 days");
});

test("the page's own controls element is used when there is one", function () {
    var f = pageFixture({controls: true});
    assert.strictEqual(f.parent.children.length, 2, "nothing was added to the page");
    assert.strictEqual(f.controls.children.length, 2);
});

test("an answer is drawn in the chart it is for, and the controls move all of them", function () {
    var f = pageFixture();
    f.requests[0].cb(null, answer());
    f.requests[1].cb(null, answer());
    assert.strictEqual(f.plots.length, 2);
    assert.deepStrictEqual(f.plots[0].data[1], [20, null, 21]);
    var toolbar = f.started.group.toolbar;
    toolbar.nowLink.attributes.href === undefined || assert.fail("now is where it is");
    toolbar.previousLink.click();
    assert.strictEqual(f.requests.length, 4, "both charts load the earlier period");
    toolbar.rangeLinks["30d"].click();
    assert.strictEqual(f.requests.length, 6);
});

test("the unit link changes the temperatures of every chart that has some", function () {
    var f = pageFixture();
    f.requests[0].cb(null, answer());
    f.requests[1].cb(null, answer());
    f.started.group.toolbar.unitLinks.F.click();
    assert.strictEqual(f.plots.length, 4, "both plots are drawn again");
    assert.deepStrictEqual(f.plots[2].data[1], [68, null, 69.8]);
    assert.deepStrictEqual(f.plots[3].data[1], [68, null, 69.8]);
});

test("a page with no chart that has a temperature has no unit links, and a page with none described has no controls", function () {
    assert.strictEqual(pageFixture({series: SERIES}).started.group.toolbar.unitLinks, null);
    var parent = fakeElement("div");
    var broken = fakeElement("div");
    broken.attributes = {"data-url": "/x", "data-series": "{nope"};
    parent.appendChild(broken);
    var charts = chart.start({document: {createElement: fakeElement, createTextNode: function (t) { return {text: t}; },
        querySelectorAll: function (selector) { return selector === ".pmaas-chart" ? [broken] : []; }, querySelector: function () { return null; }},
        global: {uPlot: function () {}}, onResize: function () {}});
    assert.strictEqual(charts.length, 0);
    assert.strictEqual(parent.children.length, 1);
});

// --- numbers as text ---

var CTX = {unit: "C", timeZone: "America/Denver", intl: null, nowMs: T0};

test("temperatures are in the unit chosen, to a tenth", function () {
    assert.strictEqual(chart.formatStat("temperature", 21.46, CTX), "21.5\u00b0C");
    assert.strictEqual(chart.formatStat("temperature", 21, CTX), "21\u00b0C");
    assert.strictEqual(chart.formatStat("temperature", 21.5, {unit: "F"}), "70.7\u00b0F");
    assert.strictEqual(chart.formatStat("temperature", -40, {unit: "F"}), "-40\u00b0F");
});

test("humidity, signal, battery and counts", function () {
    assert.strictEqual(chart.formatStat("humidity", 49.54, CTX), "49.5%");
    assert.strictEqual(chart.formatStat("rssi", -62.4, CTX), "-62 dBm");
    assert.strictEqual(chart.formatStat("percent", 86.6, CTX), "87%");
    assert.strictEqual(chart.formatStat("count", 8661.6, CTX), "8662");
    assert.strictEqual(chart.formatStat("per-month", 0.1, CTX), "3 a month".replace("3", "3") === "" ? "" : chart.formatStat("per-month", 0.1, CTX));
    assert.strictEqual(chart.formatStat("per-month", 0.1, CTX), "3% a month");
    assert.strictEqual(chart.formatStat("per-month", 0.0123, CTX), "0.4% a month");
    assert.strictEqual(chart.formatStat("days", 14.2, CTX), "about 14 days");
    assert.strictEqual(chart.formatStat("no-estimate", 1, CTX), "No estimate: not draining like an alkaline cell");
    assert.strictEqual(chart.formatStat("no-estimate", 2, CTX), "No estimate: not enough history");
    assert.strictEqual(chart.formatStat("no-estimate", 9, CTX), "No estimate");
    assert.strictEqual(chart.formatStat("milliseconds", 2.456, CTX), "2.46 ms");
    assert.strictEqual(chart.formatStat("milliseconds", 31.4, CTX), "31 ms");
    assert.strictEqual(chart.formatStat("reachability", 1, CTX), "Up");
    assert.strictEqual(chart.formatStat("reachability", 2, CTX), "Down");
    assert.strictEqual(chart.formatStat("reachability", 0, CTX), "Unknown");
    assert.strictEqual(chart.formatStat("uptime", 12 * 86400 + 3 * 3600 + 59, CTX), "12 d 3 h");
    assert.strictEqual(chart.formatStat("uptime", 5 * 3600 + 20 * 60, CTX), "5 h 20 m");
    assert.strictEqual(chart.formatStat("uptime", 40 * 60, CTX), "40 m");
    assert.strictEqual(chart.formatStat("uptime", 0, CTX), "Unknown");
    assert.strictEqual(chart.formatStat("bytes", 512, CTX), "512 B");
    assert.strictEqual(chart.formatStat("bytes", 1536, CTX), "1.5 KiB");
    assert.strictEqual(chart.formatStat("bytes", 3.2 * 1024 * 1024 * 1024, CTX), "3.2 GiB");
    assert.strictEqual(chart.formatStat("bytes", 0, CTX), "0 B");
});

test("how long ago is in words", function () {
    assert.strictEqual(chart.formatAgo(10), "just now");
    assert.strictEqual(chart.formatAgo(44), "just now");
    assert.strictEqual(chart.formatAgo(60), "1 min ago");
    assert.strictEqual(chart.formatAgo(5 * 60 + 20), "5 min ago");
    assert.strictEqual(chart.formatAgo(3600), "1 hour ago");
    assert.strictEqual(chart.formatAgo(3 * 3600), "3 hours ago");
    assert.strictEqual(chart.formatAgo(3 * 86400), "3 days ago");
});

test("days left are said roughly", function () {
    assert.strictEqual(chart.formatDays(40), "about 40 days");
    assert.strictEqual(chart.formatDays(243), "about 8 months");
    assert.strictEqual(chart.formatDays(900), "about 2.5 years");
});

test("times are in the zone, with the browser's own for none", function () {
    var intl = {DateTimeFormat: function (locale, options) { this.format = function (d) { return JSON.stringify(options) + "@" + d.getTime(); }; }};
    var ctx = {unit: "C", timeZone: "America/Denver", intl: intl, nowMs: T0 + 5 * 60000};
    assert.ok(/"hour":"numeric"/.test(chart.formatStat("clock", T0 / 1000, ctx)) && /America\/Denver/.test(chart.formatStat("clock", T0 / 1000, ctx)));
    assert.ok(/"weekday":"short"/.test(chart.formatStat("day", T0 / 1000, ctx)));
    assert.ok(/\(5 min ago\)$/.test(chart.formatStat("datetime-ago", T0 / 1000, ctx)));
    assert.strictEqual(chart.formatStat("ago", T0 / 1000, ctx), "5 min ago");
    assert.strictEqual(chart.formatClock(T0, null, intl), new Date(T0).toLocaleTimeString());
    assert.strictEqual(chart.formatDay(T0, "Mars/Olympus", {DateTimeFormat: function () { throw new RangeError("zone"); }}), new Date(T0).toLocaleDateString());
});

test("a value comes from the first row of its column, and is null when there is none", function () {
    var a = {columns: [{name: "x", values: [4, 5]}, {name: "y", values: [null]}]};
    assert.strictEqual(chart.firstValue(a, "x"), 4);
    assert.strictEqual(chart.firstValue(a, "y"), null);
    assert.strictEqual(chart.firstValue(a, "z"), null);
    assert.strictEqual(chart.firstValue(null, "x"), null);
    assert.strictEqual(chart.firstValue({}, "x"), null);
});

// --- panels ---

function statsElement(attrs) {
    var root = fakeElement("div");
    root.attributes = attrs || {"data-url": "/entity/x/data?source=current"};
    function stat(name, format) {
        var e = fakeElement("span");
        e.attributes = {"data-stat": name, "data-format": format};
        return e;
    }
    function block(stats) {
        var b = fakeElement("div");
        b.className = "stat-block";
        stats.forEach(function (st) { b.appendChild(st); });
        root.appendChild(b);
        return b;
    }
    root.temperature = stat("temperature", "temperature");
    root.humidity = stat("humidity", "humidity");
    root.tempBlock = block([root.temperature]);
    root.humidityBlock = block([root.humidity]);

    return root;
}

function panelFixture(opts) {
    opts = opts || {};
    var c = fakeClock();
    var f = {c: c, requests: [], hidden: false};
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; }};
    var root = opts.root || statsElement();
    var config = chart.readPanelConfig(root, "stats");
    f.root = root;
    f.view = new chart.PanelView({document: doc}, root, config);
    f.window = new chart.RangeWindow(c.now, "24h");
    f.panel = new chart.Panel({request: function (url, cb) { f.requests.push({url: url, cb: cb}); }, window: f.window, config: config, view: f.view,
        now: c.now, intl: null, setTimer: c.setTimer, clearTimer: c.clearTimer, isHidden: function () { return f.hidden; }});
    return f;
}

test("a panel's description is read from its element: the address, and how often if it is live", function () {
    var plain = chart.readPanelConfig(statsElement(), "stats");
    assert.strictEqual(plain.url, "/entity/x/data?source=current");
    assert.strictEqual(plain.refreshMs, null);
    assert.strictEqual(plain.convertible, true, "it has a temperature");
    var live = chart.readPanelConfig(statsElement({"data-url": "/x", "data-refresh": "30"}), "stats");
    assert.strictEqual(live.refreshMs, 30000);
    assert.strictEqual(chart.readPanelConfig(statsElement({}), "stats"), null);
    assert.strictEqual(chart.readPanelConfig(statsElement({"data-url": "/x", "data-refresh": "0"}), "stats").refreshMs, null);
});

test("a table's columns are read from its element, and without any it is not a table", function () {
    var columns = [{name: "time", label: "Day", format: "day"}, {name: "temperature_max", label: "High", format: "temperature"}];
    var table = fakeElement("div");
    table.attributes = {"data-url": "/x", "data-columns": JSON.stringify(columns)};
    var config = chart.readPanelConfig(table, "table");
    assert.deepStrictEqual(config.columns, columns);
    assert.strictEqual(config.convertible, true);
    table.attributes["data-columns"] = "[]";
    assert.strictEqual(chart.readPanelConfig(table, "table"), null);
    table.attributes["data-columns"] = "{nope";
    assert.strictEqual(chart.readPanelConfig(table, "table"), null);
    table.attributes["data-columns"] = JSON.stringify([{name: "time", label: "Day", format: "day"}]);
    assert.strictEqual(chart.readPanelConfig(table, "table").convertible, false);
});

test("a panel fills its stats from the answer, in the unit, and hides a block that has nothing", function () {
    var f = panelFixture();
    f.panel.load(false, null);
    f.requests[0].cb(null, {times: [1], columns: [{name: "temperature", unit: "C", values: [21.46]}], timeZone: "America/Denver"});
    assert.strictEqual(f.root.temperature.textContent, "21.5\u00b0C");
    assert.strictEqual(f.root.humidity.textContent, "\u2014");
    assert.strictEqual(f.root.tempBlock.attributes["data-empty"], "false");
    assert.strictEqual(f.root.humidityBlock.attributes["data-empty"], "true");
    assert.strictEqual(f.panel.timeZone(), "America/Denver");
    f.panel.setUnit("F");
    assert.strictEqual(f.root.temperature.textContent, "70.6\u00b0F");
});

test("a panel that shows the window asks for it, and one that is live does not", function () {
    var f = panelFixture();
    f.panel.load(false, null);
    assert.strictEqual(f.requests[0].url, "/entity/x/data?source=current&from=" + (T0 - DAY) / 1000 + "&to=" + T0 / 1000 + "&maxPoints=500");
    var g = panelFixture({root: statsElement({"data-url": "/entity/x/data?source=current", "data-refresh": "30"})});
    g.panel.load(false, null);
    assert.strictEqual(g.requests[0].url, "/entity/x/data?source=current");
});

test("a panel says so when its data cannot be had, and an overtaken answer is dropped", function () {
    var f = panelFixture();
    f.panel.load(false, null);
    f.requests[0].cb("The server could not be reached.");
    var message = f.root.children.filter(function (c) { return /chart-message/.test(c.className); })[0];
    assert.strictEqual(message.textContent, "The server could not be reached.");
    f.panel.load(false, null);
    f.panel.load(false, null);
    f.requests[1].cb(null, {times: [1], columns: [{name: "temperature", values: [10]}]});
    assert.strictEqual(f.root.temperature.textContent, "", "the earlier answer is too late");
    f.requests[2].cb(null, {times: [1], columns: [{name: "temperature", values: [11]}]});
    assert.strictEqual(f.root.temperature.textContent, "11\u00b0C");
});

test("a live panel loads when started and again at its interval, but not while the page is hidden", function () {
    var f = panelFixture({root: statsElement({"data-url": "/x", "data-refresh": "30"})});
    f.panel.startLive();
    assert.strictEqual(f.requests.length, 1);
    f.requests[0].cb(null, {times: [1], columns: []});
    f.c.advance(29999);
    assert.strictEqual(f.requests.length, 1);
    f.c.advance(1);
    assert.strictEqual(f.requests.length, 2);
    f.requests[1].cb(null, {times: [1], columns: []});
    f.hidden = true;
    f.c.advance(90000);
    assert.strictEqual(f.requests.length, 2);
    f.hidden = false;
    f.c.advance(30000);
    assert.strictEqual(f.requests.length, 3);
    f.panel.stop();
    f.requests[2].cb(null, {times: [1], columns: []});
    f.c.advance(120000);
    assert.strictEqual(f.requests.length, 3, "a stopped panel does not ask again");
});

test("a live panel asks again after a failure too", function () {
    var f = panelFixture({root: statsElement({"data-url": "/x", "data-refresh": "30"})});
    f.panel.startLive();
    f.requests[0].cb("The server could not be reached.");
    f.c.advance(30000);
    assert.strictEqual(f.requests.length, 2);
});

function tableElement(columns) {
    var root = fakeElement("div");
    root.attributes = {"data-url": "/entity/x/data?source=daily", "data-columns": JSON.stringify(columns)};
    return root;
}

test("a table is a row for each row of the answer, the newest first, with the unit and a dash for a gap", function () {
    var columns = [{name: "time", label: "Day", format: "datetime"}, {name: "temperature_max", label: "High", format: "temperature"},
        {name: "humidity_max", label: "Humidity", format: "humidity"}];
    var root = tableElement(columns);
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; }};
    var config = chart.readPanelConfig(root, "table");
    var view = new chart.PanelView({document: doc}, root, config);
    var answer = {times: [100, 200, 300], columns: [{name: "temperature_max", values: [20, 21, 22]}, {name: "humidity_max", values: [50, null, 52]}]};

    view.show(answer, {unit: "F", timeZone: null, intl: null, nowMs: T0});

    var table = root.children.filter(function (c) { return c.tag === "table"; })[0];
    var header = table.children[0].children[0].children.map(function (th) { return th.children[0].text; });
    assert.deepStrictEqual(header, ["Day", "High", "Humidity"]);
    var rows = table.children[1].children.map(function (tr) { return tr.children.map(function (td) { return td.children.length ? td.children[0].text : ""; }); });
    assert.strictEqual(rows.length, 3);
    assert.deepStrictEqual(rows[0].slice(1), ["71.6\u00b0F", "52%".replace("52%", "52%")]);
    assert.strictEqual(rows[1][2], "\u2014");
    assert.strictEqual(rows[0][0], chart.formatStat("datetime", 300, {timeZone: null, intl: null, nowMs: T0}));
    assert.strictEqual(rows[2][1], "68\u00b0F");

    // Shown again, it replaces the rows and does not add to them.
    view.show({times: [100], columns: [{name: "temperature_max", values: [20]}]}, {unit: "C", timeZone: null, intl: null, nowMs: T0});
    assert.strictEqual(table.children.length, 2);
    assert.strictEqual(table.children[1].children.length, 1);
});

test("a table with no rows says so", function () {
    var root = tableElement([{name: "time", label: "Day", format: "day"}]);
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; }};
    var view = new chart.PanelView({document: doc}, root, chart.readPanelConfig(root, "table"));
    view.show({times: [], columns: []}, {unit: "C", timeZone: null, intl: null, nowMs: T0});
    var message = root.children.filter(function (c) { return /chart-message/.test(c.className); })[0];
    assert.strictEqual(message.textContent, "No data in this period.");
});

// --- panels on the page ---

test("the panels of a page are loaded with the charts: those of the window move with it, and live ones do not", function () {
    var stats = statsElement({"data-url": "/entity/x/data?source=period"});
    var live = statsElement({"data-url": "/entity/x/data?source=current", "data-refresh": "30"});
    var f = pageFixture({charts: 1, panels: {".pmaas-stats": [stats, live]}});
    var urls = f.requests.map(function (r) { return r.url; });

    assert.strictEqual(f.requests.length, 3, "a chart, the stats of the window, and the live stats");
    assert.ok(urls.some(function (u) { return /source=period&from=/.test(u); }));
    assert.ok(urls.indexOf("/entity/x/data?source=current") >= 0);

    f.started.group.toolbar.previousLink.click();
    var after = f.requests.slice(3).map(function (r) { return r.url; });
    assert.strictEqual(after.length, 2, "the chart and the window's stats are loaded again, not the live one");
    assert.ok(after.every(function (u) { return u.indexOf("source=current") < 0; }));
});

test("the unit changes the temperatures of the panels too, and a page of panels with a temperature has the unit links", function () {
    var live = statsElement({"data-url": "/entity/x/data?source=current", "data-refresh": "30"});
    var f = pageFixture({charts: 1, series: SERIES, panels: {".pmaas-stats": [live]}});
    assert.ok(f.started.group.toolbar.unitLinks, "the panel has a temperature, though the chart has nothing to convert");
    var current = f.requests.filter(function (r) { return r.url.indexOf("source=current") > 0; })[0];
    current.cb(null, {times: [1], columns: [{name: "temperature", values: [20]}]});
    assert.strictEqual(live.temperature.textContent, "20\u00b0C");
    f.started.group.toolbar.unitLinks.F.click();
    assert.strictEqual(live.temperature.textContent, "68\u00b0F");
});

test("the panels still work where the chart library does not", function () {
    var live = statsElement({"data-url": "/entity/x/data?source=current", "data-refresh": "30"});
    var chartElement = fakeElement("div");
    chartElement.attributes = {"data-url": "/x", "data-series": JSON.stringify(SERIES)};
    var parent = fakeElement("div");
    parent.appendChild(chartElement);
    parent.appendChild(live);
    var requests = [];
    var clock = fakeClock();
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; },
        querySelectorAll: function (selector) { return selector === ".pmaas-chart" ? [chartElement] : selector === ".pmaas-stats" ? [live] : []; },
        querySelector: function () { return null; }};
    var charts = chart.start({document: doc, global: {}, intl: null, storage: null, now: clock.now, setTimer: clock.setTimer,
        clearTimer: clock.clearTimer, isHidden: function () { return false; }, request: function (url, cb) { requests.push({url: url, cb: cb}); },
        onResize: function () {}});
    assert.strictEqual(charts.length, 0);
    assert.strictEqual(requests.length, 1, "the panel asked");
    var message = chartElement.children.filter(function (c) { return /chart-message/.test(c.className); })[0];
    assert.ok(/does not run in this browser/.test(message.textContent));
});

// --- thermostats: durations, states, setpoints and the strip ---

test("a length of time is hours and minutes", function () {
    assert.strictEqual(chart.formatDuration(0), "0 m");
    assert.strictEqual(chart.formatDuration(44 * 60 + 20), "44 m");
    assert.strictEqual(chart.formatDuration(3 * 3600 + 12 * 60), "3 h 12 m");
    assert.strictEqual(chart.formatDuration(26 * 3600), "26 h 0 m");
    assert.strictEqual(chart.formatStat("duration", 3600, CTX), "1 h 0 m");
});

test("what the system is doing and whether it is reachable are words", function () {
    assert.strictEqual(chart.formatStat("hvac", 0, CTX), "Off");
    assert.strictEqual(chart.formatStat("hvac", 1, CTX), "Heating");
    assert.strictEqual(chart.formatStat("hvac", 2, CTX), "Cooling");
    assert.strictEqual(chart.formatStat("mode", 0, CTX), "Off");
    assert.strictEqual(chart.formatStat("mode", 1, CTX), "Heat");
    assert.strictEqual(chart.formatStat("mode", 2, CTX), "Cool");
    assert.strictEqual(chart.formatStat("mode", 3, CTX), "Heat/Cool");
    assert.strictEqual(chart.formatStat("mode", 9, CTX), "Unknown");
    assert.strictEqual(chart.formatStat("eco", 0, CTX), "Off");
    assert.strictEqual(chart.formatStat("eco", 1, CTX), "On");
    assert.strictEqual(chart.formatStat("connectivity", 1, CTX), "Online");
    assert.strictEqual(chart.formatStat("connectivity", 2, CTX), "Offline");
    assert.strictEqual(chart.formatStat("connectivity", 0, CTX), "Unknown");
});

test("a setpoint is a dashed step line on the scale it names, and a step needs uPlot's stepped paths", function () {
    var series = [{name: "temperature", label: "T", color: "#1c7ed6", axis: "left", convert: "temperature"},
        {name: "heat_setpoint", label: "Heat", color: "#e03131", axis: "left", scale: "temperature", style: "step", dash: true}];
    var stepped = function (opts) { return {stepped: opts}; };
    var u = fakeUPlot(true);
    u.paths = {stepped: stepped};
    var o = chart.plotOptions(u, chart.plotModel({times: [1, 2], columns: [{name: "temperature", values: [20, 21]}, {name: "heat_setpoint", values: [19, 19]}]}, series),
        640, {from: function () { return 0; }, to: function () { return 1; }}, {});
    assert.deepStrictEqual(o.series[2].paths, {stepped: {align: 1}});
    assert.deepStrictEqual(o.series[2].dash, [6, 4]);
    assert.strictEqual(o.series[2].scale, "temperature");
    assert.strictEqual(o.series[1].paths, undefined);
    assert.strictEqual(o.series[1].dash, undefined);
    var plain = chart.plotOptions(fakeUPlot(true), chart.plotModel({times: [1, 2], columns: [{name: "temperature", values: [20, 21]}, {name: "heat_setpoint", values: [19, 19]}]}, series),
        640, {from: function () { return 0; }, to: function () { return 1; }}, {});
    assert.strictEqual(plain.series[2].paths, undefined, "an older uPlot draws it as a line");
    assert.strictEqual(o.axes.length, 2, "the setpoint shares the temperature's axis");
});

function stripFixture(windowFromMs, windowToMs) {
    var root = fakeElement("div");
    root.attributes = {"data-url": "/entity/x/data?source=state"};
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; }};
    var config = chart.readPanelConfig(root, "strip");
    var view = new chart.PanelView({document: doc, window: {from: function () { return windowFromMs; }, to: function () { return windowToMs; }}}, root, config);
    return {root: root, view: view, config: config};
}

test("a strip is a stretch for each row, as wide as its share of the window, in the color of its state", function () {
    var f = stripFixture(0, 1000 * 1000);
    assert.strictEqual(f.config.kind, "strip");
    assert.strictEqual(f.config.convertible, false);
    f.view.show({times: [0, 250, 600, 900], columns: [{name: "state", values: [null, 1, 2, 0]}, {name: "end", values: [250, 600, 900, 1000]}]},
        {unit: "C", timeZone: null, intl: null, nowMs: 0});
    var bar = f.root.children.filter(function (c) { return /strip-bar/.test(c.className); })[0];
    var classes = bar.children.map(function (c) { return c.className; });
    assert.deepStrictEqual(classes, ["strip-segment nodata", "strip-segment heating", "strip-segment cooling", "strip-segment off"]);
    assert.deepStrictEqual(bar.children.map(function (c) { return c.style.width; }), ["25%", "35%", "30%", "10%"]);
    assert.ok(/^Heating, .* to .* \(6 m\)$/.test(bar.children[1].attributes.title), bar.children[1].attributes.title);
    assert.ok(/^No data, /.test(bar.children[0].attributes.title));
});

test("a strip names its own states, as a strip of eco mode does", function () {
    var root = fakeElement("div");
    root.attributes = {"data-url": "/entity/x/data?source=eco", "data-states": "off,eco", "data-names": "Not eco, Eco"};
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; }};
    var config = chart.readPanelConfig(root, "strip");
    assert.deepStrictEqual(config.states, ["off", "eco"]);
    assert.deepStrictEqual(config.names, ["Not eco", "Eco"]);
    var view = new chart.PanelView({document: doc, window: {from: function () { return 0; }, to: function () { return 1000 * 1000; }}}, root, config);
    view.show({times: [0, 400, 700], columns: [{name: "state", values: [0, 1, null]}, {name: "end", values: [400, 700, 1000]}]},
        {unit: "C", timeZone: null, intl: null, nowMs: 0});
    var bar = root.children.filter(function (c) { return /strip-bar/.test(c.className); })[0];
    assert.deepStrictEqual(bar.children.map(function (c) { return c.className; }),
        ["strip-segment off", "strip-segment eco", "strip-segment nodata"]);
    assert.ok(/^Eco, /.test(bar.children[1].attributes.title), bar.children[1].attributes.title);
    assert.ok(/^Not eco, /.test(bar.children[0].attributes.title), bar.children[0].attributes.title);

    // Without them it is the HVAC's.
    var plain = fakeElement("div");
    plain.attributes = {"data-url": "/entity/x/data?source=state"};
    var defaults = chart.readPanelConfig(plain, "strip");
    assert.deepStrictEqual(defaults.states, ["off", "heating", "cooling"]);
    assert.deepStrictEqual(defaults.names, ["Off", "Heating", "Cooling"]);
});

test("a strip is clipped to the window, and shown again it replaces itself", function () {
    var f = stripFixture(100 * 1000, 200 * 1000);
    var ctx = {unit: "C", timeZone: null, intl: null, nowMs: 0};
    f.view.show({times: [0, 150], columns: [{name: "state", values: [1, 2]}, {name: "end", values: [150, 400]}]}, ctx);
    var bars = function () { return f.root.children.filter(function (c) { return /strip-bar/.test(c.className); }); };
    assert.deepStrictEqual(bars()[0].children.map(function (c) { return c.style.width; }), ["50%", "50%"]);
    f.view.show({times: [100], columns: [{name: "state", values: [0]}, {name: "end", values: [200]}]}, ctx);
    assert.strictEqual(bars().length, 1);
    assert.strictEqual(bars()[0].children.length, 1);
    f.view.show({times: [], columns: []}, ctx);
    var message = f.root.children.filter(function (c) { return /chart-message/.test(c.className); })[0];
    assert.strictEqual(message.textContent, "No data in this period.");
});

test("a page's strip is loaded with the window and moves with it", function () {
    var strip = fakeElement("div");
    strip.attributes = {"data-url": "/entity/x/data?source=state"};
    var f = pageFixture({charts: 1, panels: {".pmaas-strip": [strip]}});
    assert.strictEqual(f.requests.length, 2);
    assert.ok(f.requests.some(function (r) { return /source=state&from=/.test(r.url); }));
    f.started.group.toolbar.previousLink.click();
    assert.strictEqual(f.requests.length, 4, "the chart and the strip are loaded again");
});

function markersFixture(windowFromMs, windowToMs, attributes) {
    var root = fakeElement("div");
    root.attributes = attributes || {"data-url": "/entity/x/data?source=ip_changes"};
    var doc = {createElement: fakeElement, createTextNode: function (t) { return {text: t}; }};
    var config = chart.readPanelConfig(root, "markers");
    var view = new chart.PanelView({document: doc, window: {from: function () { return windowFromMs; }, to: function () { return windowToMs; }}}, root, config);
    return {root: root, view: view, config: config};
}

test("markers are a mark at each time, at its share of the window, with the label and the time in the title", function () {
    var f = markersFixture(0, 1000 * 1000, {"data-url": "/entity/x/data?source=ip_changes", "data-marker-name": "IP changed"});
    assert.strictEqual(f.config.kind, "markers");
    assert.strictEqual(f.config.convertible, false);
    f.view.show({times: [100, 500, 2000], columns: [], labels: ["10.0.0.1", "10.0.0.2", "10.0.0.3"]},
        {unit: "C", timeZone: null, intl: null, nowMs: 0});
    var bar = f.root.children.filter(function (c) { return /marker-bar/.test(c.className); })[0];
    assert.deepStrictEqual(bar.children.map(function (c) { return c.className; }), ["marker", "marker"], "the one after the window is left out");
    assert.deepStrictEqual(bar.children.map(function (c) { return c.style.left; }), ["10%", "50%"]);
    assert.ok(/^10\.0\.0\.1, /.test(bar.children[0].attributes.title), bar.children[0].attributes.title);
    assert.strictEqual(f.view.message.style.display, "none");
});

test("a mark with no label is named by the panel, and a window with none says so and replaces itself", function () {
    var f = markersFixture(0, 1000 * 1000, {"data-url": "/x", "data-marker-name": "IP changed", "data-empty-text": "No address changes."});
    f.view.show({times: [100], columns: []}, {unit: "C", timeZone: null, intl: null, nowMs: 0});
    var bars = function () { return f.root.children.filter(function (c) { return /marker-bar/.test(c.className); }); };
    assert.ok(/^IP changed, /.test(bars()[0].children[0].attributes.title), bars()[0].children[0].attributes.title);
    f.view.show({times: [], columns: []}, {unit: "C", timeZone: null, intl: null, nowMs: 0});
    assert.strictEqual(bars().length, 1, "it replaces itself");
    assert.strictEqual(bars()[0].children.length, 0);
    assert.strictEqual(f.view.message.textContent, "No address changes.");
    assert.strictEqual(f.view.message.style.display, "block");
});

test("markers with no text for an empty window say nothing, as that is the default", function () {
    var f = markersFixture(0, 1000 * 1000, {"data-url": "/x"});
    assert.strictEqual(f.config.emptyText, "");
    f.view.show({times: [], columns: []}, {unit: "C", timeZone: null, intl: null, nowMs: 0});
    assert.strictEqual(f.view.message.style.display, "none");
    var bar = f.root.children.filter(function (c) { return /marker-bar/.test(c.className); })[0];
    assert.strictEqual(bar.children.length, 0, "the strip is there, empty");
});

test("a page's markers are loaded with the window and move with it", function () {
    var markers = fakeElement("div");
    markers.attributes = {"data-url": "/entity/x/data?source=ip_changes"};
    var f = pageFixture({charts: 1, panels: {".pmaas-markers": [markers]}});
    assert.strictEqual(f.requests.length, 2);
    assert.ok(f.requests.some(function (r) { return /source=ip_changes&from=/.test(r.url); }));
    f.started.group.toolbar.previousLink.click();
    assert.strictEqual(f.requests.length, 4, "the chart and the markers are loaded again");
});

test("a chart that fits its axes uses the number of steps that leaves the least of the plot empty", function () {
    // 0 to 51 in 5 steps needs a step of 20, so 100, and half of the plot is empty; 6 steps of 10 is 60.
    var bounds = {rate: {min: 0, max: 51}};
    assert.strictEqual(chart.niceRange(0, 51, 5).max, 100);
    assert.strictEqual(chart.fitIntervals(bounds), 6);
    assert.strictEqual(chart.niceRange(0, 51, 6).max, 60);
    // Where 5 is as good as any other, it is kept: 0 to 50 fits exactly in 5 steps of 10.
    assert.strictEqual(chart.fitIntervals({rate: {min: 0, max: 50}}), 5);
    // Every scale has the same number, the one that is best for them together.
    var both = chart.fitIntervals({rate: {min: 0, max: 51}, loss: {min: 0, max: 61}});
    assert.ok([4, 5, 6, 7, 8].indexOf(both) >= 0);
    // No values at all is the usual number.
    assert.strictEqual(chart.fitIntervals({}), chart.TICK_INTERVALS);
});

test("a model is given the fitted number of steps only by a chart that asks for it", function () {
    var model = {empty: false, timeZone: null, data: [[1, 2, 3], [0, 25, 51]], series: [{config: {name: "rate", scale: "rate"}, unit: "Mbps"}]};
    var usual = chart.applyUnits(model, "C", false);
    var fitted = chart.applyUnits(model, "C", true);
    assert.strictEqual(usual.intervals, chart.TICK_INTERVALS);
    assert.strictEqual(usual.ranges.rate.max, 100);
    assert.strictEqual(fitted.intervals, 6);
    assert.strictEqual(fitted.ranges.rate.max, 60);
    assert.strictEqual(chart.applyUnits(model, "C").ranges.rate.max, 100, "a chart that does not say is as it was");
    var config = chart.readConfig(elementWith({"data-url": "/e", "data-series": JSON.stringify(SERIES), "data-fit-axes": "true"}));
    assert.strictEqual(config.fitAxes, true);
    assert.strictEqual(chart.readConfig(elementWith({"data-url": "/e", "data-series": JSON.stringify(SERIES)})).fitAxes, false);
});

function bitsModel(a, b) {
    return {empty: false, timeZone: null, data: [[1, 2, 3], a, b], series: [
        {config: {name: "rate_in", scale: "rate", convert: "bits"}, unit: "bps"},
        {config: {name: "rate_out", scale: "rate", convert: "bits"}, unit: "bps"}]};
}

test("a bit rate is shown in the largest unit that its scale reaches, the same for every series of the scale", function () {
    var cases = [
        [[0, 0, 0], [null, null, null], "bps", 1],
        [[0, 500, 999], [10, 20, 30], "bps", 1],
        [[0, 1000, 20000], [5, 6, 7], "Kbps", 1e3],
        [[0, 999999, 5], [5, 6, 7], "Kbps", 1e3],
        [[0, 1e6, 5], [5, 6, 7], "Mbps", 1e6],
        [[0, 50e6, 5], [5, 6, 7], "Mbps", 1e6],
        [[0, 20, 5], [5, 2.5e9, 7], "Gbps", 1e9]
    ];

    cases.forEach(function (c) {
        var shown = chart.applyUnits(bitsModel(c[0], c[1]), "C", false);
        assert.strictEqual(shown.series[0].unit, c[2], c[2]);
        assert.strictEqual(shown.series[1].unit, c[2], "the other series of the scale has the same unit");
        assert.strictEqual(shown.data[1][2], c[0][2] / c[3]);
    });
});

test("a bit rate has its gaps kept, its ranges in the unit it is shown in, and its unit in the shape of the plot", function () {
    var shown = chart.applyUnits(bitsModel([0, 30e6, null], [10e6, 51e6, 20e6]), "C", true);
    assert.strictEqual(shown.data[1][2], null);
    assert.strictEqual(shown.data[2][1], 51);
    assert.strictEqual(shown.ranges.rate.max, 60, "round steps of the unit, fitted: 6 steps of 10");
    var quiet = chart.applyUnits(bitsModel([0, 30e3, null], [10e3, 51e3, 20e3]), "C", true);
    assert.notStrictEqual(chart.plotShape(shown), chart.plotShape(quiet), "a plot is built again when the unit changes");
    // A series that is not marked as a bit rate is left as it is.
    var plain = chart.applyUnits({empty: false, timeZone: null, data: [[1], [5e6]], series: [{config: {name: "x", scale: "x"}, unit: "bps"}]}, "C", false);
    assert.strictEqual(plain.data[1][0], 5e6);
    assert.strictEqual(plain.series[0].unit, "bps");
});

function bytesModel(received, sent) {
    return {empty: false, timeZone: null, data: [[1000, 87400, 173800], received, sent], series: [
        {config: {name: "bytes_in", scale: "bytes", convert: "bytes", style: "bars", side: "left"}, unit: "B"},
        {config: {name: "bytes_out", scale: "bytes", convert: "bytes", style: "bars", side: "right"}, unit: "B"}]};
}

test("bytes are shown in the largest unit of 1024 that their scale reaches, the same for both series", function () {
    var GIB = Math.pow(1024, 3);
    [[[0, 500, 1023], [1, 2, 3], "B", 1], [[0, 2048, 5], [1, 2, 3], "KiB", 1024], [[0, 3 * 1024 * 1024, 5], [1, 2, 3], "MiB", 1048576],
     [[0, 5, 6], [1, 2.5 * GIB, 3], "GiB", GIB], [[0, 5, 6], [1, 3 * Math.pow(1024, 4), 3], "TiB", Math.pow(1024, 4)],
     [[null, null, null], [null, null, null], "B", 1]].forEach(function (c) {
        var shown = chart.applyUnits(bytesModel(c[0], c[1]), "C", false);
        assert.strictEqual(shown.series[0].unit, c[2], c[2]);
        assert.strictEqual(shown.series[1].unit, c[2]);
        assert.strictEqual(shown.data[1][1], c[0][1] === null ? null : c[0][1] / c[3]);
    });
    assert.deepStrictEqual(Object.keys(chart.byteUnits(bytesModel([5, 6, 7], [1, 2, 3]))), ["bytes"]);
});

test("bars are drawn from zero, so their scale reaches it, and a day is drawn over its middle", function () {
    var GIB = Math.pow(1024, 3);
    var shown = chart.applyUnits(bytesModel([40 * GIB, 45 * GIB, 50 * GIB], [41 * GIB, 42 * GIB, 51 * GIB]), "C", false);
    assert.strictEqual(shown.ranges.bytes.min, 0, "the lowest bar is 40, and the scale starts at zero");
    assert.ok(shown.ranges.bytes.max >= 51);
    assert.deepStrictEqual(shown.data[0], [1000, 87400, 173800], "points are as they were unless they are days");
    var days = chart.applyUnits(bytesModel([1, 2, 3], [1, 2, 3]), "C", false, true);
    assert.deepStrictEqual(days.data[0], [1000 + 43200, 87400 + 43200, 173800 + 43200]);
    assert.strictEqual(days.dayBars, true);
    assert.strictEqual(chart.applyUnits(bytesModel([1, 2, 3], [1, 2, 3]), "C", false).dayBars, false);
});

test("a bar series is drawn as bars, one on each side of its time, and the others as before", function () {
    var seen = [];
    var uPlot = {paths: {bars: function (o) { seen.push(o); return "bars"; }, stepped: function () { return "stepped"; }}};
    assert.strictEqual(chart.seriesPaths(uPlot, {style: "bars", side: "left"}), "bars");
    assert.strictEqual(chart.seriesPaths(uPlot, {style: "bars", side: "right"}), "bars");
    assert.deepStrictEqual(seen.map(function (o) { return o.align; }), [-1, 1]);
    assert.strictEqual(seen[0].size[0], 0.4, "a bar is two fifths of its day, so a pair is four fifths");
    assert.strictEqual(chart.seriesPaths(uPlot, {style: "step"}), "stepped");
    assert.strictEqual(chart.seriesPaths(uPlot, {}), undefined);
    assert.strictEqual(chart.seriesPaths({paths: {}}, {style: "bars"}), undefined, "an older uPlot draws a line");
    var o = chart.plotOptions(fakeUPlot(true), chart.plotModel({times: [1, 2], columns: [{name: "bytes_in", values: [1, 2]}]}, [{name: "bytes_in", label: "Received", color: "#1c7ed6", axis: "left", style: "bars", side: "left"}]),
        640, {from: function () { return 0; }, to: function () { return 1; }}, {});
    assert.strictEqual(o.series[1].fill, "#1c7ed6", "a bar is filled");
});

test("a chart of days has the date in its tooltip, and the chart reads it from its element", function () {
    var text = chart.formatLongDay(Date.UTC(2026, 11, 27, 19), "America/Denver", Intl);
    assert.strictEqual(text, "Sun, Dec 27, 2026");
    var config = chart.readConfig(elementWith({"data-url": "/e", "data-series": JSON.stringify(SERIES), "data-day-bars": "true"}));
    assert.strictEqual(config.dayBars, true);
    assert.strictEqual(chart.readConfig(elementWith({"data-url": "/e", "data-series": JSON.stringify(SERIES)})).dayBars, false);
});

function switchFixture(maxDays) {
    var shortSide = fakeElement("div");
    var longSide = fakeElement("div");
    shortSide.attributes = {"data-view": "short"};
    longSide.attributes = {"data-view": "long"};
    var table = fakeElement("div");
    table.attributes = {"data-url": "/entity/x/data?source=daily", "data-columns": JSON.stringify([{name: "time", label: "Day", format: "day"}])};
    shortSide.appendChild(table);
    var bars = fakeElement("div");
    bars.attributes = {"data-url": "/entity/x/data?source=daily", "data-series": JSON.stringify(CONVERT_SERIES), "data-default-range": "24h"};
    longSide.appendChild(bars);
    var holder = fakeElement("div");
    holder.className = "pmaas-switch";
    holder.attributes = {"data-max-days": String(maxDays)};
    holder.appendChild(shortSide);
    holder.appendChild(longSide);
    var f = pageFixture({charts: 0, panels: {".pmaas-switch": [holder], ".pmaas-table": [table]}, extraCharts: [bars]});
    f.shortSide = shortSide;
    f.longSide = longSide;
    return f;
}

test("a switch shows the table for a window of a day or two, and the chart for a longer one, and loads only what it shows", function () {
    var f = switchFixture(3);
    assert.strictEqual(f.shortSide.style.display, "", "24 hours shows the table");
    assert.strictEqual(f.longSide.style.display, "none");
    assert.strictEqual(f.requests.length, 1, "only the table is loaded");
    assert.ok(/source=daily&from=/.test(f.requests[0].url));
    var group = f.started.group;
    group.selectRange("7d");
    assert.strictEqual(f.shortSide.style.display, "none", "7 days shows the chart");
    assert.strictEqual(f.longSide.style.display, "");
    assert.strictEqual(f.requests.length, 2, "and loads only the chart");
    group.selectRange("24h");
    assert.strictEqual(f.shortSide.style.display, "");
    assert.strictEqual(f.longSide.style.display, "none");
    assert.strictEqual(f.requests.length, 3);
});

test("a window of exactly the most days is still the short side", function () {
    var f = switchFixture(7);
    f.started.group.selectRange("7d");
    assert.strictEqual(f.shortSide.style.display, "");
    assert.strictEqual(f.longSide.style.display, "none");
});

function slotFixture(valuesByName, config) {
    var times = [0, 86400];
    var model = {data: [times], series: [], timeZone: null};
    Object.keys(valuesByName).forEach(function (name) {
        model.series.push({config: {name: name}, unit: ""});
        model.data.push(valuesByName[name]);
    });
    var u = {valToPos: function (v, scale) { return scale === "x" ? v / 86400 * 100 : 200 - v; }};
    var calls = [];
    var path = {rect: function (x, y, w, h) { calls.push(["rect", x, y, w, h]); }, moveTo: function (x, y) { calls.push(["moveTo", x, y]); },
        lineTo: function (x, y) { calls.push(["lineTo", x, y]); }};
    var paths = chart.seriesPaths({}, config, {model: model}, function () { return path; });
    var index = Object.keys(valuesByName).indexOf(config.name) + 1;
    return {result: paths(u, index, 0, 1), calls: calls};
}

test("a bar in a slot of the day is drawn from zero across its share of the day, and a range from its lowest to its highest", function () {
    var bar = slotFixture({heating: [10, null]}, {name: "heating", style: "bars", slot: 2, slots: 4, scale: "percent"});
    // A day is 100 px wide and four fifths of it is shared by 4 slots of 20: the third starts at the middle of the day, 0 here, and a
    // bar is nine tenths of its slot, in the middle of it. A value of 10 is 10 px above zero, which is at 200.
    assert.deepStrictEqual(bar.calls, [["rect", 1, 190, 18, 10]]);
    assert.ok(bar.result.fill && bar.result.stroke);
    assert.deepStrictEqual(slotFixture({heating: [0, null]}, {name: "heating", style: "bars", slot: 2, slots: 4, scale: "percent"}).calls, [], "no time, no bar");
    var range = slotFixture({low: [5, 6], high: [15, null]}, {name: "high", style: "range", low: "low", slot: 0, slots: 4});
    assert.deepStrictEqual(range.calls, [["rect", -39, 185, 18, 10]], "from 5 to 15, in the first slot, and none where there is no value");
});

test("a tick is a line across its slot at the value, hidden series draw nothing, and a note is in the tooltip", function () {
    var tick = slotFixture({avg: [10, 20]}, {name: "avg", style: "tick", slot: 0, slots: 2});
    assert.deepStrictEqual(tick.calls.slice(0, 2), [["moveTo", -38, 190], ["lineTo", -2, 190]]);
    assert.strictEqual(tick.result.fill, null);
    assert.strictEqual(chart.seriesPaths({}, {style: "hidden"}, {model: null})(), null);
    var model = chart.plotModel({times: [1, 2], columns: [{name: "heating_pct", unit: "%", values: [22, 0]}, {name: "heating_seconds", unit: "s", values: [18720, 0]}]},
        [{name: "heating_pct", label: "Heating", scale: "percent", note: {column: "heating_seconds", format: "duration"}}]);
    assert.strictEqual(chart.describeSeries(model.series[0], 22, 0), "Heating: 22% (5 h 12 m)");
    assert.strictEqual(chart.describeSeries(model.series[0], 0, 1), "Heating: 0% (0 m)");
    assert.strictEqual(chart.describeSeries({config: {label: "x"}, unit: "u", note: null}, 3, 0), "x: 3u");
    var plain = chart.plotModel({times: [1], columns: [{name: "a", values: [1]}]}, [{name: "a", label: "A", note: {column: "missing", format: "duration"}}]);
    assert.strictEqual(plain.series[0].note, null, "no such column, no note");
});

test("the x axis of a chart of days has a label for the middle of each day, and fewer where they would not fit", function () {
    var axis = chart.dayAxis({}, null);
    var DAYS = 86400;
    var start = Date.UTC(2026, 11, 21) / 1000;
    var u = {width: 700, data: [[start + DAYS / 2, start + DAYS * 1.5]]};
    assert.strictEqual(axis.grid.show, false, "no lines through the bars");
    var splits = axis.splits(u, 0, start, start + 7 * DAYS);
    assert.strictEqual(splits.length, 7);
    assert.strictEqual(splits[0], start + DAYS / 2, "the middle of the first day");
    assert.strictEqual(splits[6] - splits[0], 6 * DAYS);
    var labels = axis.values(u, splits.slice(0, 2).map(function (t) { return t + 0; }));
    assert.strictEqual(labels.length, 2);
    assert.ok(/^[A-Z][a-z]{2} \d{1,2}$/.test(labels[0]), labels[0]);
    var crowded = axis.splits({width: 300, data: u.data}, 0, start, start + 30 * DAYS);
    assert.ok(crowded.length < 30 && crowded.length >= 5, "every few days: " + crowded.length);
    assert.strictEqual(crowded[1] - crowded[0], 6 * DAYS, "evenly");
    var shifted = axis.splits({width: 700, data: [[]]}, 0, start, start + 3 * DAYS);
    assert.strictEqual(shifted.length, 3, "with no data the middles of the days of the window");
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
