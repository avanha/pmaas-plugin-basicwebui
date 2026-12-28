/*
 * The charts on the page of an entity. A page asks for one with an element like
 *
 *   <div class="pmaas-chart" data-url="/entity/<id>/data?source=climate" data-default-range="24h"
 *        data-series='[{"name":"temperature","label":"Temperature","color":"#e4572e","axis":"left"},
 *                      {"name":"humidity","label":"Humidity","color":"#2e86de","axis":"right"}]'></div>
 *
 * and this script draws it with uPlot: a line (or filled) series for each column of the data source's answer it has a
 * description for, on a left and a right axis. The charts of a page share one set of controls, in an element with the class
 * pmaas-chart-controls if there is one (and before the first chart if not): links for the range (24 hours, 7 days, 30 days), for the
 * window before and after, and for now, and for the unit of temperatures. They all show the same window, and move together.
 * The data comes from the data endpoint (see the entity history spec, 3.7): columnar JSON, UTC epoch seconds, with null for a gap. A window that ends now refreshes itself (every minute on 24 hours, 5 minutes on 7 days, an hour on 30 days); one that ends earlier has nothing to refresh.
 *
 * A series that says "convert":"temperature" is in degrees Celsius from the server, and the controls have links that show it in Celsius or
 * Fahrenheit (Celsius until the browser chooses, and then the choice is kept in its storage). Each scale gets 5 equal, round steps
 * and every axis has a tick on each, so the right axis's ticks are on the left axis's grid lines.
 *
 * The times on the axes are in the time zone the server answered with (the server's own), so that they agree with the days it
 * grouped by, and in the browser's when the server named none.
 *
 * uPlot is this plugin's own file (static/uplot, see SOURCE there), which the page loads before this script. If a browser cannot run
 * it (it is written for newer browsers than this file is), the chart says so.
 *
 * Like page.js this is plain ES5, for the older browsers that are still on a wall somewhere, and the logic is in objects that
 * are given everything they use from outside, so that it can be tested with fakes: see js_test/chart_test.js.
 */
(function (global) {
    "use strict";

    var HOUR = 60 * 60 * 1000;
    var DAY = 24 * HOUR;

    var MINUTE = 60 * 1000;

    /**
     * The ranges the links offer, in order, and how often a window that ends now of each is refreshed: a point on a longer range
     * is a longer span of time, so it changes more slowly.
     */
    var RANGES = [
        {key: "24h", label: "24 hours", ms: DAY, refreshMs: MINUTE},
        {key: "7d", label: "7 days", ms: 7 * DAY, refreshMs: 5 * MINUTE},
        {key: "30d", label: "30 days", ms: 30 * DAY, refreshMs: HOUR}
    ];
    var MIN_POINTS = 100;
    var MAX_POINTS = 1000;
    var PLOT_HEIGHT = 260;

    function rangeByKey(key) {
        for (var i = 0; i < RANGES.length; i++) {
            if (RANGES[i].key === key) {
                return RANGES[i];
            }
        }

        return RANGES[0];
    }

    /**
     * The window a chart shows: a range, ending at a time or at now. Moving it back or forward moves it by one range, and it
     * cannot be moved past now.
     */
    function RangeWindow(now, rangeKey) {
        this.now = now;
        this.range = rangeByKey(rangeKey);
        // null means the window ends now, and follows it.
        this.endMs = null;
    }

    RangeWindow.prototype.to = function () {
        return this.endMs === null ? this.now() : this.endMs;
    };

    RangeWindow.prototype.from = function () {
        return this.to() - this.range.ms;
    };

    RangeWindow.prototype.atNow = function () {
        return this.endMs === null;
    };

    /** A different range, ending where this one does. */
    RangeWindow.prototype.setRange = function (key) {
        this.range = rangeByKey(key);
    };

    RangeWindow.prototype.previous = function () {
        this.endMs = this.to() - this.range.ms;
    };

    RangeWindow.prototype.next = function () {
        if (this.endMs === null) {
            return;
        }

        var end = this.endMs + this.range.ms;

        this.endMs = end >= this.now() ? null : end;
    };

    RangeWindow.prototype.goToNow = function () {
        this.endMs = null;
    };

    /** The address of the data for a window: the page's data address, with the range and how many points can be used. */
    function dataUrl(base, fromMs, toMs, maxPoints) {
        return base + (base.indexOf("?") >= 0 ? "&" : "?") +
            "from=" + Math.floor(fromMs / 1000) + "&to=" + Math.ceil(toMs / 1000) + "&maxPoints=" + maxPoints;
    }

    /** How many points a chart this wide can use: about one a pixel, and not so few that a narrow one is a sketch. */
    function pointsFor(widthPx) {
        return Math.max(MIN_POINTS, Math.min(MAX_POINTS, Math.round(widthPx || 0)));
    }

    /** "C" is degrees Celsius; everything else is shown as it was sent. */
    function unitLabel(unit) {
        return unit === "C" ? "\u00b0C" : (unit || "");
    }

    /**
     * The values of the column that a series gives in its tooltip as well (note: {column, format}), such as the time that a bar of a
     * share of the day was for, or null if it has none or the answer has no such column.
     */
    function noteValues(config, columns, count) {
        if (!config.note || !config.note.column) {
            return null;
        }

        for (var c = 0; c < columns.length; c++) {
            if (columns[c].name === config.note.column && columns[c].values && columns[c].values.length === count) {
                return columns[c].values;
            }
        }

        return null;
    }

    /**
     * What to plot from an answer of the data endpoint: the series that the page described and the answer has a column for,
     * and the data for uPlot, which is the times followed by a column of values for each series, null being a gap.
     */
    function plotModel(answer, seriesConfigs) {
        var times = answer && answer.times ? answer.times : [];
        var columns = answer && answer.columns ? answer.columns : [];
        var series = [];
        var data = [times];

        for (var i = 0; i < seriesConfigs.length; i++) {
            var config = seriesConfigs[i];
            var column = null;

            for (var c = 0; c < columns.length; c++) {
                if (columns[c].name === config.name) {
                    column = columns[c];
                }
            }

            if (column !== null && column.values && column.values.length === times.length) {
                series.push({config: config, unit: unitLabel(column.unit), note: noteValues(config, columns, times.length)});
                data.push(column.values);
            }
        }

        return {
            empty: times.length === 0 || series.length === 0,
            data: data,
            series: series,
            timeZone: answer && answer.timeZone ? answer.timeZone : null
        };
    }

    /** What the series and the axes of a model are, as a string: when it changes, the plot has to be built again. */
    function plotShape(model) {
        var parts = [model.timeZone || ""];

        for (var i = 0; i < model.series.length; i++) {
            parts.push(model.series[i].config.name + ":" + model.series[i].unit);
        }

        return parts.join("|");
    }

    var TICK_INTERVALS = 5;
    var UNIT_KEY = "pmaas.chart.temperatureUnit";

    function toFahrenheit(celsius) {
        return celsius * 9 / 5 + 32;
    }

    /** The smallest 1, 2 or 5 times a power of ten that is at least step. */
    function niceStep(step) {
        if (!(step > 0)) {
            return 1;
        }

        var base = Math.pow(10, Math.floor(Math.log(step) / Math.LN10));
        var multiples = [1, 2, 5, 10];

        for (var i = 0; i < multiples.length; i++) {
            if (multiples[i] * base >= step * (1 - 1e-9)) {
                return multiples[i] * base;
            }
        }

        return 10 * base;
    }

    function tidy(value) {
        return Number(value.toFixed(6));
    }

    /**
     * A range for values between min and max that is a whole number of equal, round steps: intervals of them, so that every axis
     * of a chart can have the same number of grid lines, and each axis's ticks land on them. Null when there are no values.
     */
    function niceRange(min, max, intervals) {
        if (!isFinite(min) || !isFinite(max)) {
            return null;
        }

        var span = max - min;

        if (span <= 0) {
            span = Math.max(Math.abs(max) * 0.1, 1);
        }

        var step = niceStep(span / intervals);
        var start = Math.floor(min / step + 1e-9) * step;

        while (start + intervals * step < max - step * 1e-9) {
            step = niceStep(step * 1.01);
            start = Math.floor(min / step + 1e-9) * step;
        }

        return {min: tidy(start), max: tidy(start + intervals * step), step: step};
    }

    // The numbers of steps a chart that fits its axes may use, and how much a number other than TICK_INTERVALS has to gain, in the part
    // of the plot that is empty, to be used.
    var FIT_INTERVALS = [4, 5, 6, 7, 8];
    var FIT_PREFERENCE = 0.02;

    /**
     * How many steps to give the scales of a chart so that as little of it as possible is empty: every scale of a chart has the same
     * number, so that their ticks are on the same lines, and each number gives round steps that cover a scale's values with more or less
     * to spare. bounds is {scale: {min, max}}. The usual number is kept unless another one is a good deal tighter.
     */
    function fitIntervals(bounds) {
        var best = TICK_INTERVALS;
        var bestWaste = null;

        for (var i = 0; i < FIT_INTERVALS.length; i++) {
            var n = FIT_INTERVALS[i];
            var waste = 0;
            var scales = 0;

            for (var name in bounds) {
                if (Object.prototype.hasOwnProperty.call(bounds, name)) {
                    var range = niceRange(bounds[name].min, bounds[name].max, n);
                    var span = bounds[name].max - bounds[name].min;

                    if (range !== null) {
                        waste += 1 - (span > 0 ? span : 0) / (range.max - range.min);
                        scales++;
                    }
                }
            }

            if (scales === 0) {
                return TICK_INTERVALS;
            }

            waste = waste / scales + (n === TICK_INTERVALS ? 0 : FIT_PREFERENCE);

            if (bestWaste === null || waste < bestWaste - 1e-9) {
                best = n;
                bestWaste = waste;
            }
        }

        return best;
    }

    /** The tick positions of a scale whose range is a niceRange: intervals + 1 evenly spaced, ends included. */
    function tickSplits(scaleMin, scaleMax, intervals) {
        var splits = [];

        for (var i = 0; i <= intervals; i++) {
            splits.push(tidy(scaleMin + (scaleMax - scaleMin) * i / intervals));
        }

        return splits;
    }

    // The units a series can be shown in, largest first, for a rate in bits (1000 apart, as the speeds of links are) and for bytes
    // (1024 apart, as the netmon cards show them).
    var BIT_RATE_UNITS = [{factor: 1e9, label: "Gbps"}, {factor: 1e6, label: "Mbps"}, {factor: 1e3, label: "Kbps"}, {factor: 1, label: "bps"}];
    var BYTE_UNITS = [{factor: Math.pow(1024, 4), label: "TiB"}, {factor: Math.pow(1024, 3), label: "GiB"},
        {factor: Math.pow(1024, 2), label: "MiB"}, {factor: 1024, label: "KiB"}, {factor: 1, label: "B"}];

    /**
     * The unit that the series of a model that are of a kind (convert: "bits", in bits per second from the server, or "bytes") are
     * shown in, for each scale: the largest one that the largest value of the scale reaches, so that its axis never starts at a fraction
     * of a unit. A scale with no values, or only zeros, is in the smallest.
     */
    function scaledUnits(model, kind, units) {
        var highest = {};
        var result = {};

        for (var i = 0; i < model.series.length; i++) {
            if (model.series[i].config.convert !== kind) {
                continue;
            }

            var scale = model.series[i].config.scale || model.series[i].config.name;
            var values = model.data[i + 1];

            highest[scale] = highest[scale] || 0;

            for (var v = 0; v < values.length; v++) {
                if (values[v] !== null && values[v] !== undefined && Math.abs(values[v]) > highest[scale]) {
                    highest[scale] = Math.abs(values[v]);
                }
            }
        }

        for (var name in highest) {
            if (Object.prototype.hasOwnProperty.call(highest, name)) {
                var unit = units[units.length - 1];

                for (var u = 0; u < units.length; u++) {
                    if (highest[name] >= units[u].factor) {
                        unit = units[u];

                        break;
                    }
                }

                result[name] = unit;
            }
        }

        return result;
    }

    function bitRateUnits(model) {
        return scaledUnits(model, "bits", BIT_RATE_UNITS);
    }

    function byteUnits(model) {
        return scaledUnits(model, "bytes", BYTE_UNITS);
    }

    // Half a day, which a bar of a day is moved by so that it is drawn over the day, and not from its start.
    var HALF_DAY = 12 * 3600;

    /**
     * The model as it is shown: a series described as convert: "temperature" is in degrees Celsius from the server, and is converted
     * if the unit is "F", and one described as convert: "bits" is in the unit that suits its scale (see bitRateUnits). Each scale gets a range of TICK_INTERVALS round steps that covers its values, so that the axes, which have
     * as many ticks as that, have their ticks on the same lines.
     */
    function applyUnits(model, unit, fit, dayBars) {
        var data = [model.data[0]];
        var series = [];
        var bounds = {};
        var bitUnits = bitRateUnits(model);
        var sizeUnits = byteUnits(model);

        if (dayBars) {
            // A point of a day is at the start of the day, and its bar is drawn over the middle of it.
            data = [model.data[0].map(function (t) {
                return t + HALF_DAY;
            })];
        }

        for (var i = 0; i < model.series.length; i++) {
            var s = model.series[i];
            var values = model.data[i + 1];
            var converted = s.config.convert === "temperature" && unit === "F";
            var shownValues = values;
            var shownUnit = converted ? "\u00b0F" : s.unit;
            var bits = s.config.convert === "bits" ? bitUnits[s.config.scale || s.config.name] :
                (s.config.convert === "bytes" ? sizeUnits[s.config.scale || s.config.name] : null);

            if (converted) {
                shownValues = values.map(function (v) {
                    return v === null || v === undefined ? null : toFahrenheit(v);
                });
            }

            if (bits) {
                shownValues = values.map(function (v) {
                    return v === null || v === undefined ? null : v / bits.factor;
                });
                shownUnit = bits.label;
            }

            data.push(shownValues);
            series.push({config: s.config, unit: shownUnit, note: s.note || null});

            var scale = s.config.scale || s.config.name;

            // A bar is drawn up from zero, so the range of its scale reaches it.
            if (s.config.style === "bars") {
                bounds[scale] = bounds[scale] || {min: 0, max: 0};
                bounds[scale].min = Math.min(bounds[scale].min, 0);
                bounds[scale].max = Math.max(bounds[scale].max, 0);
            }

            for (var v = 0; v < shownValues.length; v++) {
                var value = shownValues[v];

                if (value === null || value === undefined) {
                    continue;
                }

                if (!bounds[scale]) {
                    bounds[scale] = {min: value, max: value};
                }

                bounds[scale].min = Math.min(bounds[scale].min, value);
                bounds[scale].max = Math.max(bounds[scale].max, value);
            }
        }

        var ranges = {};
        var intervals = fit ? fitIntervals(bounds) : TICK_INTERVALS;

        for (var name in bounds) {
            if (Object.prototype.hasOwnProperty.call(bounds, name)) {
                ranges[name] = niceRange(bounds[name].min, bounds[name].max, intervals);
            }
        }

        return {empty: model.empty, data: data, series: series, timeZone: model.timeZone, ranges: ranges, intervals: intervals, dayBars: !!dayBars};
    }

    function hasConvertible(seriesConfigs) {
        for (var i = 0; i < seriesConfigs.length; i++) {
            if (seriesConfigs[i].convert === "temperature") {
                return true;
            }
        }

        return false;
    }

    /** The temperature unit a browser shows, "C" unless it chose "F". Storage that is missing or throws is no choice. */
    function readUnit(storage) {
        try {
            return storage && storage.getItem(UNIT_KEY) === "F" ? "F" : "C";
        } catch (error) {
            return "C";
        }
    }

    function saveUnit(storage, unit) {
        try {
            if (storage) {
                storage.setItem(UNIT_KEY, unit);
            }
        } catch (error) {
            // Kept for as long as the page lives.
        }
    }

    /**
     * One chart: asks for the data of the window it is given, which is shared with the other charts of the page (see ChartGroup),
     * and has its view show it. It does not draw: the view does.
     *
     * env: request(url, callback(error, answer)), width() (of the plot, for how many points to ask for), window (a RangeWindow),
     * config {url, series}, and view: showData(model, fromMs, toMs), showEmpty(), showError(text), busy(bool), setUnit(unit).
     */
    function Chart(env) {
        this.env = env;
        this.sequence = 0;
        this.model = null;
    }

    Chart.prototype.stop = function () {
        this.sequence++;
    };

    Chart.prototype.setUnit = function (unit) {
        this.env.view.setUnit(unit);
    };

    Chart.prototype.resize = function () {
        this.env.view.resize();
    };

    /** The time zone the server answered with, null before it has. */
    Chart.prototype.timeZone = function () {
        return this.model ? this.model.timeZone : null;
    };

    /**
     * Asks for the data of the window. Only the newest request counts: an answer to an older one, which the page has moved on
     * from, is dropped, and done is not called for it. silent is a refresh, which does not blank what is shown while it waits.
     * done() is called when the answer, or the failure, has been shown.
     */
    Chart.prototype.load = function (silent, done) {
        var self = this;
        var sequence = ++this.sequence;
        var fromMs = this.env.window.from();
        var toMs = this.env.window.to();

        if (!silent) {
            this.env.view.busy(true);
        }

        this.env.request(dataUrl(this.env.config.url, fromMs, toMs, pointsFor(this.env.width())), function (error, answer) {
            if (sequence !== self.sequence) {
                return;
            }

            self.env.view.busy(false);

            if (error) {
                self.env.view.showError(error);
            } else {
                self.model = plotModel(answer, self.env.config.series);

                if (self.model.empty) {
                    self.env.view.showEmpty();
                } else {
                    self.env.view.showData(self.model, fromMs, toMs);
                }
            }

            if (done) {
                done();
            }
        });
    };

    /**
     * What the charts of a page share: the window they show (a range, and where it ends), the controls that move it, the unit
     * temperatures are in, and the refresh. Moving the window loads every chart again.
     *
     * env: now(), setTimer(fn, ms), clearTimer(id), isHidden(), defaultRange, storage. Set toolbar (setControls(controls),
     * setUnit(unit)) before start, and add the charts.
     */
    function ChartGroup(env) {
        this.env = env;
        this.window = new RangeWindow(env.now, env.defaultRange);
        this.unit = readUnit(env.storage);
        // The charts and panels that show the window, which are loaded again when it moves, and the panels that are live, which
        // show how things are now whatever the window is, and refresh themselves (see Panel).
        this.charts = [];
        this.live = [];
        // The places that show one of two things by the length of the window (see addSwitch).
        this.switches = [];
        this.toolbar = null;
        this.timer = null;
        this.reloadId = 0;
    }

    /**
     * A place on the page that shows one of two things (its children with data-view="short" and data-view="long") by how long the
     * window is: the long one if the window is more than maxDays long. A table of a day or two is clearer than a chart of two bars, and a
     * chart is clearer than a table of thirty rows. What is not shown is not loaded.
     */
    ChartGroup.prototype.addSwitch = function (element, maxDays) {
        var sw = {element: element, maxDays: maxDays, long: false, children: []};

        this.switches.push(sw);

        return sw;
    };

    /** Shows the side of each switch that suits the window, and marks the charts and panels on the other side as hidden. */
    ChartGroup.prototype.applySwitches = function () {
        var span = this.window.to() - this.window.from();

        this.switches.forEach(function (sw) {
            sw.long = span > sw.maxDays * DAY;
            sw.children.forEach(function (child) {
                child.element.style.display = (child.view === "long") === sw.long ? "" : "none";
            });
        });

        this.charts.forEach(function (member) {
            if (!member.switchView) {
                return;
            }

            var wasHidden = member.hidden === true;

            member.hidden = (member.switchView.view === "long") !== member.switchView.parent.long;

            // A chart that was hidden has the width it had when it was, which is none.
            if (wasHidden && !member.hidden && typeof member.resize === "function") {
                member.resize();
            }
        });
    };

    ChartGroup.prototype.add = function (chart) {
        this.charts.push(chart);
    };

    ChartGroup.prototype.addLive = function (panel) {
        this.live.push(panel);
    };

    ChartGroup.prototype.start = function () {
        this.reload(false);
        this.live.forEach(function (panel) {
            panel.startLive();
        });
    };

    ChartGroup.prototype.stop = function () {
        this.cancelTimer();
        this.reloadId++;
        this.charts.concat(this.live).forEach(function (member) {
            member.stop();
        });
    };

    ChartGroup.prototype.cancelTimer = function () {
        if (this.timer !== null) {
            this.env.clearTimer(this.timer);
            this.timer = null;
        }
    };

    ChartGroup.prototype.controls = function () {
        var ranges = [];
        var timeZone = null;

        for (var i = 0; i < RANGES.length; i++) {
            ranges.push({key: RANGES[i].key, label: RANGES[i].label, active: RANGES[i].key === this.window.range.key});
        }

        var members = this.charts.concat(this.live);

        for (var c = 0; c < members.length && timeZone === null; c++) {
            timeZone = members[c].timeZone();
        }

        return {
            ranges: ranges,
            canNext: !this.window.atNow(),
            canNow: !this.window.atNow(),
            from: this.window.from(),
            to: this.window.to(),
            timeZone: timeZone
        };
    };

    /**
     * Loads the window into every chart. A reload that is overtaken by another is forgotten, so the refresh waits for the newest.
     * The refresh is set once all the charts have shown their answer.
     */
    ChartGroup.prototype.reload = function (silent) {
        var self = this;
        var id = ++this.reloadId;

        this.applySwitches();

        var shown = this.charts.filter(function (member) {
            return member.hidden !== true;
        });
        var pending = shown.length;

        this.cancelTimer();
        this.toolbar.setControls(this.controls());

        function loaded() {
            if (id !== self.reloadId) {
                return;
            }

            pending--;

            if (pending === 0) {
                self.toolbar.setControls(self.controls());
                self.scheduleRefresh();
            }
        }

        if (pending === 0) {
            return;
        }

        shown.forEach(function (chart) {
            chart.load(silent, loaded);
        });
    };

    /** A window that ends now is refreshed at the interval of its range; one that ended earlier has nothing new in it. */
    ChartGroup.prototype.scheduleRefresh = function () {
        var self = this;

        if (!this.window.atNow()) {
            return;
        }

        this.timer = this.env.setTimer(function () {
            self.timer = null;

            if (self.env.isHidden()) {
                // Nobody is looking: keep the time, and look again when they might be.
                self.scheduleRefresh();
            } else {
                self.reload(true);
            }
        }, this.window.range.refreshMs);
    };

    ChartGroup.prototype.selectRange = function (key) {
        this.window.setRange(key);
        this.reload(false);
    };

    ChartGroup.prototype.previous = function () {
        this.window.previous();
        this.reload(false);
    };

    ChartGroup.prototype.next = function () {
        this.window.next();
        this.reload(false);
    };

    ChartGroup.prototype.goToNow = function () {
        this.window.goToNow();
        this.reload(false);
    };

    /** Shows the temperatures of every chart in the unit, "C" or "F", and keeps the choice for this browser. */
    ChartGroup.prototype.setUnit = function (unit) {
        if (unit === this.unit) {
            return;
        }

        this.unit = unit;
        saveUnit(this.env.storage, unit);
        this.toolbar.setUnit(unit);
        this.charts.concat(this.live).forEach(function (member) {
            member.setUnit(unit);
        });
    };

    /** The time, as text, in the zone the chart is in (a name), or the browser's. */
    function formatTime(ms, timeZone, intl, withYear) {
        var date = new Date(ms);

        if (intl && timeZone) {
            try {
                var options = {month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: timeZone};

                if (withYear) {
                    options.year = "numeric";
                }

                return new intl.DateTimeFormat("en-US", options).format(date);
            } catch (error) {
                // A zone this browser does not know: fall through to its own.
            }
        }

        return date.toLocaleString();
    }

    /** A day, as text, in the zone the chart is in or the browser's: "Sat, Dec 27, 2026". The time is any in the day. */
    function formatLongDay(ms, timeZone, intl) {
        var date = new Date(ms);

        if (intl && timeZone) {
            try {
                return new intl.DateTimeFormat("en-US", {
                    weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: timeZone}).format(date);
            } catch (error) {
                // A zone this browser does not know: fall through to its own.
            }
        }

        return date.toLocaleDateString();
    }

    /** "Dec 27, 10:00 AM \u2013 Dec 28, 10:00 AM", with the year when the window is not within this year. */
    function formatWindow(fromMs, toMs, timeZone, intl, nowMs) {
        var thisYear = new Date(nowMs).getFullYear();
        var withYear = new Date(fromMs).getFullYear() !== thisYear || new Date(toMs).getFullYear() !== thisYear;

        return formatTime(fromMs, timeZone, intl, withYear) + " \u2013 " + formatTime(toMs, timeZone, intl, withYear);
    }

    /** Why uPlot cannot be used, or null if it can: the page loads its script first, and a browser that cannot run it leaves it out. */
    function libraryProblem(global) {
        return typeof global.uPlot === "function" ? null : "The chart library does not run in this browser.";
    }

    /** The text of a series in the tooltip: its name, and its value at the cursor with its unit. */
    function describeSeries(series, value, index) {
        if (value === null || value === undefined) {
            return series.config.label + ": \u2014";
        }

        var text = series.config.label + ": " + (Math.round(value * 10) / 10) + series.unit;

        if (series.note && index !== undefined && series.note[index] !== null && series.note[index] !== undefined) {
            text += " (" + formatNote(series.config.note.format, series.note[index]) + ")";
        }

        return text;
    }

    /** What a note says: a length of time in seconds as "5 h 12 m", or a number as it is. */
    function formatNote(format, value) {
        return format === "duration" ? formatDuration(value) : String(Math.round(value * 10) / 10);
    }

    // How much of the width of a day its bars take, and how much of its share of that a bar takes.
    var DAY_FILL = 0.8;
    var SLOT_FILL = 0.9;
    var DAY_SECONDS = 86400;

    /**
     * Where the bar of a point is: the x and the width, in pixels of the canvas, of the bar of slot `slot` of `slots` of the day of the
     * point. A day is drawn over the middle of its time (see applyUnits), and its slots are side by side across DAY_FILL of it.
     */
    function slotBar(u, time, slot, slots) {
        var center = u.valToPos(time, "x", true);
        var dayWidth = Math.abs(u.valToPos(time + DAY_SECONDS, "x", true) - center);
        var slotWidth = dayWidth * DAY_FILL / slots;
        var left = center - dayWidth * DAY_FILL / 2 + slot * slotWidth;
        var width = slotWidth * SLOT_FILL;

        return {x: left + (slotWidth - width) / 2, width: width};
    }

    /**
     * The paths of a series of bars that are in a slot of the day (config.slot of config.slots): from zero for style "bars", from the
     * values of the series named in config.low for "range", which is a bar from the lowest to the highest, and for "tick" a short line
     * across the slot at the value, such as the average. current is what holds the model that is shown, which has the other series.
     */
    function slotPaths(uPlot, config, current, makePath) {
        return function (u, seriesIdx, idx0, idx1) {
            var model = current.model;
            var scale = config.scale || config.name;
            var times = model.data[0];
            var values = model.data[seriesIdx];
            var lows = null;

            if (config.style === "range") {
                for (var k = 0; k < model.series.length; k++) {
                    if (model.series[k].config.name === config.low) {
                        lows = model.data[k + 1];
                    }
                }
            }

            var path = makePath();

            for (var i = idx0; i <= idx1; i++) {
                if (values[i] === null || values[i] === undefined) {
                    continue;
                }

                var bar = slotBar(u, times[i], config.slot, config.slots);
                var top = u.valToPos(values[i], scale, true);

                if (config.style === "tick") {
                    path.moveTo(bar.x, top);
                    path.lineTo(bar.x + bar.width, top);

                    continue;
                }

                var bottomValue = lows !== null ? lows[i] : 0;

                // A bar from zero of nothing is no bar, and not a line one pixel high.
                if (bottomValue === null || bottomValue === undefined || (lows === null && values[i] === 0)) {
                    continue;
                }

                var bottom = u.valToPos(bottomValue, scale, true);

                path.rect(bar.x, Math.min(top, bottom), bar.width, Math.max(Math.abs(bottom - top), 1));
            }

            return config.style === "tick" ? {stroke: path, fill: null} : {stroke: path, fill: path};
        };
    }

    /**
     * How a series is drawn, which is as a line unless it says otherwise: a step holds its value until the next one, as a setpoint does,
     * and a bar is a bar from zero, on the left of its time or on the right of it (side), so that two series have bars side by side. A
     * series with a slot is a bar, a range or a tick in one of several slots of the day (see slotPaths), and one of style "hidden" is
     * not drawn, for what only the tooltip and the scale of a chart need.
     */
    function seriesPaths(uPlot, config, current, makePath) {
        if (config.style === "hidden") {
            return function () {
                return null;
            };
        }

        if ((config.style === "bars" || config.style === "range" || config.style === "tick") && config.slots) {
            return slotPaths(uPlot, config, current || {model: null}, makePath || function () {
                return new Path2D();
            });
        }

        if (config.style === "step" && uPlot.paths && uPlot.paths.stepped) {
            return uPlot.paths.stepped({align: 1});
        }

        if (config.style === "bars" && uPlot.paths && uPlot.paths.bars) {
            return uPlot.paths.bars({size: [0.4, 60], align: config.side === "left" ? -1 : 1});
        }

        return undefined;
    }

    var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    // The least width of a label of a day, such as "Dec 21", with room around it, in pixels.
    var DAY_LABEL_WIDTH = 56;

    /**
     * The x axis of a chart of days: a label under the middle of each day, which is where its bars are, and not the times of day of a
     * time axis. Where there is not room for the label of each day, it is every second, third or so on.
     */
    function dayAxis(uPlot, timeZone) {
        function dateOf(seconds) {
            return timeZone && typeof uPlot.tzDate === "function" ? uPlot.tzDate(new Date(seconds * 1000), timeZone) : new Date(seconds * 1000);
        }

        return {
            stroke: "#555",
            grid: {show: false},
            ticks: {show: false},
            splits: function (u, axisIdx, scaleMin, scaleMax) {
                var days = Math.max(Math.round((scaleMax - scaleMin) / DAY_SECONDS), 1);
                var every = Math.max(Math.ceil(days * DAY_LABEL_WIDTH / Math.max(u.width, 1)), 1);
                var first = Math.floor(scaleMin / DAY_SECONDS) * DAY_SECONDS;
                var anchor = u.data && u.data[0] && u.data[0].length > 0 ? u.data[0][0] : first + HALF_DAY;
                var splits = [];

                // The times of the points are the middles of the days (see applyUnits), and so are the labels.
                for (var t = anchor - Math.ceil((anchor - scaleMin) / DAY_SECONDS) * DAY_SECONDS, n = 0; t <= scaleMax; t += DAY_SECONDS, n++) {
                    if (t >= scaleMin && n % every === 0) {
                        splits.push(t);
                    }
                }

                return splits;
            },
            values: function (u, values) {
                return values.map(function (v) {
                    var date = dateOf(v);

                    return MONTHS[date.getMonth()] + " " + date.getDate();
                });
            }
        };
    }

    /** The options uPlot is built with for a model, and the size it has. */
    function plotOptions(uPlot, model, width, window, hooks, holder) {
        // The model that is current, which a plot that is given new data keeps reading its ranges from.
        var current = holder || {model: model};
        var series = [{}];
        var axes = [model.dayBars ? dayAxis(uPlot, model.timeZone) : {stroke: "#555", grid: {stroke: "#00000014"}}];
        var scales = {x: {time: true, range: function () {
            return [window.from() / 1000, window.to() / 1000];
        }}};
        var timeZone = model.timeZone;

        for (var i = 0; i < model.series.length; i++) {
            var s = model.series[i];
            var scale = s.config.scale || s.config.name;
            var right = s.config.axis === "right";

            series.push({
                label: s.config.label,
                scale: scale,
                stroke: s.config.color,
                width: 2,
                fill: s.config.style === "area" ? s.config.color + "26" :
                    (s.config.style === "bars" || s.config.style === "range" ? s.config.color : undefined),
                // A step holds its value until the next one, as a setpoint does; a dash tells a setting from a measurement.
                paths: seriesPaths(uPlot, s.config, current),
                dash: s.config.dash ? [6, 4] : undefined,
                points: {show: false},
                spanGaps: false
            });

            if (!scales[scale]) {
                (function (scaleName) {
                    scales[scaleName] = {range: function (u, dataMin, dataMax) {
                        var range = current.model.ranges ? current.model.ranges[scaleName] : null;

                        return range ? [range.min, range.max] : [dataMin === null ? 0 : dataMin, dataMax === null ? 1 : dataMax];
                    }};
                })(scale);
                (function (unit) {
                    axes.push({
                        scale: scale,
                        side: right ? 1 : 3,
                        stroke: s.config.color,
                        // Only the left axis draws the grid. Both have the same number of ticks, on the same lines.
                        grid: {show: !right, stroke: "#00000014"},
                        splits: function (u, axisIdx, scaleMin, scaleMax) {
                            return tickSplits(scaleMin, scaleMax, current.model.intervals || TICK_INTERVALS);
                        },
                        size: 64,
                        values: function (u, values) {
                            return values.map(function (v) {
                                return v === null ? "" : tidy(v) + unit;
                            });
                        }
                    });
                })(s.unit);
            }
        }

        var options = {
            width: width,
            height: PLOT_HEIGHT,
            scales: scales,
            axes: axes,
            series: series,
            legend: {show: false},
            cursor: {drag: {x: false, y: false}, points: {size: 8}},
            hooks: hooks
        };

        if (timeZone && typeof uPlot.tzDate === "function") {
            options.tzDate = function (ts) {
                return uPlot.tzDate(new Date(ts * 1e3), timeZone);
            };
        }

        return options;
    }

    function makeElement(document, tag, className, text) {
        var element = document.createElement(tag);

        if (className) {
            element.className = className;
        }

        if (text !== undefined) {
            element.appendChild(document.createTextNode(text));
        }

        return element;
    }

    /**
     * A plain link that does something on the page. It can be made unavailable, which leaves its text where it is and takes the link
     * away: it has no address, is not in the tab order, and a press does nothing.
     */
    function makeLink(document, text, title, onPress) {
        var link = makeElement(document, "a", "chart-link", text);

        link.available = true;
        link.setAttribute("title", title);
        link.addEventListener("click", function (event) {
            if (event && event.preventDefault) {
                event.preventDefault();
            }

            if (link.available) {
                onPress();
            }
        }, false);
        link.setAvailable = function (available) {
            link.available = available;
            link.className = "chart-link" + (available ? "" : " unavailable") + (link.className.indexOf(" unit-first") >= 0 ? " unit-first" : "");

            if (available) {
                link.setAttribute("href", "#");
                link.setAttribute("role", "link");
                link.removeAttribute("aria-disabled");
            } else {
                link.removeAttribute("href");
                link.removeAttribute("role");
                link.setAttribute("aria-disabled", "true");
            }
        };
        link.setAvailable(true);

        return link;
    }

    /** The page's elements for one chart, and what its Chart tells them to show: the plot, and a message in its place. */
    function DomView(env, root, config, unit) {
        this.env = env;
        this.document = env.document;
        this.root = root;
        this.config = config;
        this.plot = null;
        this.shape = null;
        this.model = null;
        // The window on the time axis, which the plot reads each time it scales, so that it is one object for as long as the plot lives.
        this.bounds = {fromMs: 0, toMs: 0};
        // What the plot reads its ranges from, as it is shown (see applyUnits), and the model as the server sent it.
        this.holder = {model: null};
        this.raw = null;
        this.unit = unit === "F" ? "F" : "C";
        this.build();
    }

    /** Shows the temperatures in the unit, "C" or "F", and the data that is on the chart again in it. */
    DomView.prototype.setUnit = function (unit) {
        if (unit === this.unit) {
            return;
        }

        this.unit = unit;

        if (this.raw !== null) {
            this.showData(this.raw, this.bounds.fromMs, this.bounds.toMs);
        }
    };

    /** How wide the plot can be: the width of the element it is drawn in, or of the chart if that has none yet. */
    DomView.prototype.width = function () {
        return this.surface.clientWidth || this.root.clientWidth || 0;
    };

    DomView.prototype.element = function (tag, className, text) {
        return makeElement(this.document, tag, className, text);
    };

    DomView.prototype.build = function () {
        this.message = this.element("div", "chart-message");
        this.surface = this.element("div", "chart-surface");
        this.tooltip = this.element("div", "chart-tooltip");
        this.tooltip.style.display = "none";

        this.root.appendChild(this.message);
        this.root.appendChild(this.surface);
    };

    DomView.prototype.busy = function (isBusy) {
        this.root.setAttribute("aria-busy", isBusy ? "true" : "false");
        this.root.className = this.root.className.replace(/ chart-busy/g, "") + (isBusy ? " chart-busy" : "");
    };

    DomView.prototype.say = function (text, isError) {
        this.message.textContent = text;
        this.message.className = "chart-message" + (isError ? " chart-error" : "");
        this.message.style.display = text ? "block" : "none";
    };

    DomView.prototype.showEmpty = function () {
        this.say("No data in this period.", false);
        this.surface.style.display = "none";
    };

    DomView.prototype.showError = function (text) {
        this.say(text, true);
        this.surface.style.display = "none";
    };

    DomView.prototype.destroyPlot = function () {
        if (this.plot !== null) {
            this.plot.destroy();
            this.plot = null;
        }

        this.shape = null;
    };

    DomView.prototype.showData = function (model, fromMs, toMs) {
        var self = this;
        this.raw = model;
        model = applyUnits(model, this.unit, this.config.fitAxes, this.config.dayBars);

        var shape = plotShape(model);

        this.say("", false);
        this.surface.style.display = "block";
        this.bounds.fromMs = fromMs;
        this.bounds.toMs = toMs;
        this.model = model;
        this.holder.model = model;

        if (this.plot !== null && this.shape === shape) {
            // The same chart with new data. Setting it scales the time axis again, to the new bounds.
            this.plot.setData(model.data);

            return;
        }

        this.destroyPlot();

        var hooks = {
            setCursor: [function (u) {
                self.updateTooltip(u);
            }]
        };

        var bounds = this.bounds;
        var window = {
            from: function () {
                return bounds.fromMs;
            },
            to: function () {
                return bounds.toMs;
            }
        };

        try {
            this.plot = new this.env.global.uPlot(
                plotOptions(this.env.global.uPlot, model, this.width(), window, hooks, this.holder), model.data, this.surface);
            this.plot.over.appendChild(this.tooltip);
        } catch (error) {
            // An old browser can load the library and still fail to draw with it.
            this.destroyPlot();
            this.showError("The chart could not be drawn in this browser" + (error && error.message ? " (" + error.message + ")" : "") + ".");

            return;
        }

        this.shape = shape;
    };

    /** The tooltip follows the cursor and says the time and the value of each series at it. */
    DomView.prototype.updateTooltip = function (u) {
        var index = u.cursor.idx;

        if (index === null || index === undefined || !this.model) {
            this.tooltip.style.display = "none";

            return;
        }

        var at = this.model.data[0][index];
        var lines = [this.model.dayBars ?
            formatLongDay(at * 1000, this.model.timeZone, this.env.intl) :
            formatTime(at * 1000, this.model.timeZone, this.env.intl, true)];

        for (var i = 0; i < this.model.series.length; i++) {
            lines.push(describeSeries(this.model.series[i], this.model.data[i + 1][index], index));
        }

        this.tooltip.textContent = lines.join("\n");
        this.tooltip.style.display = "block";
        this.tooltip.style.left = Math.min(u.cursor.left + 12, Math.max(u.over.clientWidth - 170, 0)) + "px";
        this.tooltip.style.top = "8px";
    };

    DomView.prototype.resize = function () {
        if (this.plot !== null) {
            this.plot.setSize({width: this.width(), height: PLOT_HEIGHT});
        }
    };

    var DASH = "\u2014";

    /** A number with the given decimals, and no more of them than it has. */
    function decimals(value, places) {
        return String(Number(value.toFixed(places)));
    }

    /** Time of day in the zone, "4:12 PM", or the browser's own if there is no zone or it is not known. */
    function formatClock(ms, timeZone, intl) {
        if (intl && timeZone) {
            try {
                return new intl.DateTimeFormat("en-US", {hour: "numeric", minute: "2-digit", timeZone: timeZone}).format(new Date(ms));
            } catch (error) {
                // A zone this browser does not know: fall through to its own.
            }
        }

        return new Date(ms).toLocaleTimeString();
    }

    /** A day, "Sat, Sep 28", in the zone. */
    function formatDay(ms, timeZone, intl) {
        if (intl && timeZone) {
            try {
                return new intl.DateTimeFormat("en-US", {weekday: "short", month: "short", day: "numeric", timeZone: timeZone}).format(new Date(ms));
            } catch (error) {
                // A zone this browser does not know: fall through to its own.
            }
        }

        return new Date(ms).toLocaleDateString();
    }

    /** How long ago, in the words of a person: "just now", "5 min ago", "3 hours ago", "2 days ago". */
    function formatAgo(seconds) {
        if (seconds < 45) {
            return "just now";
        }

        var minutes = Math.round(seconds / 60);

        if (minutes < 60) {
            return minutes + " min ago";
        }

        var hours = Math.round(minutes / 60);

        if (hours < 48) {
            return hours + (hours === 1 ? " hour ago" : " hours ago");
        }

        return Math.round(hours / 24) + " days ago";
    }

    /** A length of time in seconds as hours and minutes: "3 h 12 m", "45 m", "0 m". Days are hours, since it is a total of running time. */
    function formatDuration(seconds) {
        var minutes = Math.round(seconds / 60);

        if (minutes < 60) {
            return minutes + " m";
        }

        return Math.floor(minutes / 60) + " h " + (minutes % 60) + " m";
    }

    /** A number of bytes in units of 1024, as the netmon cards show them: "512 B", "1.5 KiB", "3.2 GiB". */
    function formatBytes(bytes) {
        var units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
        var exponent = 0;
        var scaled = bytes;

        while (scaled >= 1024 && exponent < units.length - 1) {
            scaled /= 1024;
            exponent++;
        }

        return (exponent === 0 ? String(Math.round(scaled)) : scaled.toFixed(1)) + " " + units[exponent];
    }

    /** An uptime as days, hours and minutes, the two largest that are not zero: "12 d 3 h", "5 h 20 m", "40 m". A host that does not
     *  report its uptime has none, which is "Unknown", as on its card. */
    function formatUptime(seconds) {
        if (!(seconds > 0)) {
            return "Unknown";
        }

        var days = Math.floor(seconds / 86400);
        var hours = Math.floor((seconds % 86400) / 3600);
        var minutes = Math.floor((seconds % 3600) / 60);

        if (days > 0) {
            return days + " d " + hours + " h";
        }

        if (hours > 0) {
            return hours + " h " + minutes + " m";
        }

        return minutes + " m";
    }

    /** A span of days as a person would say it, roughly: "about 40 days", "about 8 months", "about 2.5 years". */
    function formatDays(days) {
        if (days < 60) {
            return "about " + Math.round(days) + " days";
        }

        if (days < 700) {
            return "about " + Math.round(days / 30.4) + " months";
        }

        return "about " + decimals(days / 365, 1) + " years";
    }

    /**
     * A number of a data source's answer as text, by the format a page asked for. ctx: unit ("C" or "F", for the formats that are of a
     * temperature), timeZone, intl, and nowMs. The value is in the units the data source gives it in: degrees Celsius, percent, dBm,
     * epoch seconds, days.
     */
    function formatStat(format, value, ctx) {
        switch (format) {
        case "temperature":
            return decimals(ctx.unit === "F" ? toFahrenheit(value) : value, 1) + (ctx.unit === "F" ? "\u00b0F" : "\u00b0C");
        case "humidity":
            return decimals(value, 1) + "%";
        case "percent":
            return Math.round(value) + "%";
        case "rssi":
            return Math.round(value) + " dBm";
        case "count":
            return String(Math.round(value));
        case "clock":
            return formatClock(value * 1000, ctx.timeZone, ctx.intl);
        case "datetime":
            return formatTime(value * 1000, ctx.timeZone, ctx.intl, false);
        case "day":
            return formatDay(value * 1000, ctx.timeZone, ctx.intl);
        case "ago":
            return formatAgo(Math.max((ctx.nowMs - value * 1000) / 1000, 0));
        case "datetime-ago":
            return formatTime(value * 1000, ctx.timeZone, ctx.intl, false) + " (" + formatAgo(Math.max((ctx.nowMs - value * 1000) / 1000, 0)) + ")";
        case "duration":
            return formatDuration(value);
        case "hvac":
            return value === 1 ? "Heating" : value === 2 ? "Cooling" : "Off";
        case "mode":
            return ["Off", "Heat", "Cool", "Heat/Cool"][value] || "Unknown";
        case "eco":
            return value === 0 ? "Off" : "On";
        case "connectivity":
            return value === 1 ? "Online" : value === 2 ? "Offline" : "Unknown";
        case "per-month":
            return decimals(value * 30.4, 1) + "% a month";
        case "days":
            return formatDays(value);
        case "milliseconds":
            return decimals(value, value < 10 ? 2 : 0) + " ms";
        case "reachability":
            return value === 1 ? "Up" : value === 2 ? "Down" : "Unknown";
        case "bytes":
            return formatBytes(value);
        case "uptime":
            return formatUptime(value);
        case "no-estimate":
            return value === 1 ? "No estimate: not draining like an alkaline cell" : value === 2 ? "No estimate: not enough history" : "No estimate";
        default:
            return decimals(value, 2);
        }
    }

    /** The value of a column in the first row of an answer, null if there is no such column or it has no value. */
    function firstValue(answer, name) {
        var columns = answer && answer.columns ? answer.columns : [];

        for (var i = 0; i < columns.length; i++) {
            if (columns[i].name === name) {
                var value = columns[i].values && columns[i].values.length ? columns[i].values[0] : null;

                return value === undefined ? null : value;
            }
        }

        return null;
    }

    /** The value of a column at a row, null if there is none. */
    function valueAt(answer, name, row) {
        var columns = answer && answer.columns ? answer.columns : [];

        for (var i = 0; i < columns.length; i++) {
            if (columns[i].name === name) {
                var value = columns[i].values ? columns[i].values[row] : null;

                return value === undefined ? null : value;
            }
        }

        return null;
    }

    /**
     * A panel of numbers from a data source, rather than a chart: it asks for its data, and its view shows it. One that shows the
     * window (the period's stats, the daily table) is loaded by its group, as a chart is. One that is live (refresh is set, in
     * milliseconds) shows how things are now, whatever the window is, and asks again itself.
     *
     * env: request(url, callback(error, answer)), window (a RangeWindow), config {url, refreshMs}, view: show(answer, ctx),
     * showError(text), busy(bool), and now(), intl, setTimer, clearTimer, isHidden.
     */
    function Panel(env) {
        this.env = env;
        this.sequence = 0;
        this.answer = null;
        this.unit = "C";
        this.timer = null;
        this.live = env.config.refreshMs !== null && env.config.refreshMs !== undefined;
    }

    Panel.prototype.timeZone = function () {
        return this.answer && this.answer.timeZone ? this.answer.timeZone : null;
    };

    Panel.prototype.setUnit = function (unit) {
        this.unit = unit;
        this.render();
    };

    Panel.prototype.resize = function () {};

    Panel.prototype.render = function () {
        if (this.answer !== null) {
            this.env.view.show(this.answer, {
                unit: this.unit, timeZone: this.timeZone(), intl: this.env.intl, nowMs: this.env.now()
            });
        }
    };

    Panel.prototype.stop = function () {
        this.sequence++;

        if (this.timer !== null) {
            this.env.clearTimer(this.timer);
            this.timer = null;
        }
    };

    /** Asks for the data, for the window if the panel shows it. Like a chart, only the newest request counts. */
    Panel.prototype.load = function (silent, done) {
        var self = this;
        var sequence = ++this.sequence;
        var url = this.env.config.url;

        if (!this.live) {
            url = dataUrl(url, this.env.window.from(), this.env.window.to(), 500);
        }

        if (!silent) {
            this.env.view.busy(true);
        }

        this.env.request(url, function (error, answer) {
            if (sequence !== self.sequence) {
                return;
            }

            self.env.view.busy(false);

            if (error) {
                self.env.view.showError(error);
            } else {
                self.answer = answer;
                self.render();
            }

            if (done) {
                done();
            }
        });
    };

    /** A live panel: loads now, and again every so often, but not while nobody is looking. */
    Panel.prototype.startLive = function () {
        var self = this;

        this.load(false, function () {
            self.scheduleLive();
        });
    };

    Panel.prototype.scheduleLive = function () {
        var self = this;

        this.timer = this.env.setTimer(function () {
            self.timer = null;

            if (self.env.isHidden()) {
                self.scheduleLive();

                return;
            }

            self.load(true, function () {
                self.scheduleLive();
            });
        }, this.env.config.refreshMs);
    };

    /**
     * The page's elements for a panel. A panel of stats is a piece of the page with elements that say which column they show, as
     * data-stat="temperature" data-format="temperature", and blocks (class stat-block) that are hidden when none of their stats has a
     * value, as for a sensor that has no humidity. A table has the columns it is to have in data-columns, as [{name, label, format}],
     * a row for each row of the answer, the newest first; the name "time" is the time of the row.
     */
    function PanelView(env, root, config) {
        this.env = env;
        this.document = env.document;
        this.root = root;
        this.config = config;
        this.message = makeElement(this.document, "div", "chart-message");
        this.message.style.display = "none";
        this.root.appendChild(this.message);
        this.table = null;
        this.body = null;
        this.strip = null;
    }

    PanelView.prototype.busy = function (isBusy) {
        this.root.setAttribute("aria-busy", isBusy ? "true" : "false");
    };

    PanelView.prototype.say = function (text, isError) {
        this.message.textContent = text;
        this.message.className = "chart-message" + (isError ? " chart-error" : "");
        this.message.style.display = text ? "block" : "none";
    };

    PanelView.prototype.showError = function (text) {
        this.say(text, true);
    };

    PanelView.prototype.show = function (answer, ctx) {
        this.say("", false);

        if (this.config.kind === "table") {
            this.showTable(answer, ctx);
        } else if (this.config.kind === "strip") {
            this.showStrip(answer, ctx);
        } else if (this.config.kind === "markers") {
            this.showMarkers(answer, ctx);
        } else {
            this.showStats(answer, ctx);
        }
    };

    PanelView.prototype.showStats = function (answer, ctx) {
        var stats = this.root.querySelectorAll("[data-stat]");
        var blocks = this.root.querySelectorAll(".stat-block");
        var i;

        for (i = 0; i < stats.length; i++) {
            var value = firstValue(answer, stats[i].getAttribute("data-stat"));

            stats[i].textContent = value === null ? DASH : formatStat(stats[i].getAttribute("data-format"), value, ctx);
            stats[i].setAttribute("data-empty", value === null ? "true" : "false");
        }

        for (i = 0; i < blocks.length; i++) {
            var inside = blocks[i].querySelectorAll("[data-stat]");
            var any = false;

            for (var j = 0; j < inside.length; j++) {
                any = any || inside[j].getAttribute("data-empty") === "false";
            }

            blocks[i].setAttribute("data-empty", any ? "false" : "true");
        }
    };

    // What a strip shows for each state number, as the class of its stretch and as the name in its title, unless the strip says what it
    // shows (data-states and data-names, each a list with a comma between): the HVAC's state is off, heating and cooling.
    var STRIP_STATES = ["off", "heating", "cooling"];
    var STRIP_NAMES = ["Off", "Heating", "Cooling"];

    function listOf(value, fallback) {
        if (!value) {
            return fallback;
        }

        return value.split(",").map(function (item) { return item.replace(/^\s+|\s+$/g, ""); });
    }

    /**
     * A strip of what a thermostat's HVAC was doing: a stretch for each row of the answer (its start, its end in the column "end",
     * and its state in the column "state", empty for no data), as wide as its share of the window.
     */
    PanelView.prototype.showStrip = function (answer, ctx) {
        var times = answer && answer.times ? answer.times : [];
        var from = this.env.window.from() / 1000;
        var span = this.env.window.to() / 1000 - from;
        var bar = makeElement(this.document, "div", "strip-bar");
        var states = this.config.states || STRIP_STATES;
        var names = this.config.names || STRIP_NAMES;

        for (var i = 0; i < times.length && span > 0; i++) {
            var start = Math.max(times[i], from);
            var end = Math.min(valueAt(answer, "end", i) === null ? times[i] : valueAt(answer, "end", i), from + span);
            var state = valueAt(answer, "state", i);

            if (!(end > start)) {
                continue;
            }

            var piece = makeElement(this.document, "div", "strip-segment " + (state === null ? "nodata" : states[state] || states[0]));

            piece.style.width = ((end - start) / span * 100) + "%";
            piece.setAttribute("title", (state === null ? "No data" : names[state] || names[0]) + ", " +
                formatTime(start * 1000, ctx.timeZone, ctx.intl, false) + " to " + formatTime(end * 1000, ctx.timeZone, ctx.intl, false) +
                " (" + formatDuration(end - start) + ")");
            bar.appendChild(piece);
        }

        if (this.strip === undefined || this.strip === null) {
            this.strip = bar;
            this.root.appendChild(bar);
        } else {
            this.root.replaceChild(bar, this.strip);
            this.strip = bar;
        }

        this.say(times.length ? "" : "No data in this period.", false);
    };

    /**
     * Markers: a mark at each time of the answer, as wide as any other (a few pixels, whatever the window), with the label of the row
     * and its time in the title. They are for things that happened, such as an address that changed, and not for stretches of time.
     */
    PanelView.prototype.showMarkers = function (answer, ctx) {
        var times = answer && answer.times ? answer.times : [];
        var labels = answer && answer.labels ? answer.labels : [];
        var from = this.env.window.from() / 1000;
        var span = this.env.window.to() / 1000 - from;
        var bar = makeElement(this.document, "div", "marker-bar");
        var shown = 0;

        for (var i = 0; i < times.length && span > 0; i++) {
            if (times[i] < from || times[i] > from + span) {
                continue;
            }

            var mark = makeElement(this.document, "div", "marker");
            var label = labels[i] ? labels[i] : this.config.markerName;

            mark.style.left = ((times[i] - from) / span * 100) + "%";
            mark.setAttribute("title", label + ", " + formatTime(times[i] * 1000, ctx.timeZone, ctx.intl, false));
            bar.appendChild(mark);
            shown++;
        }

        if (this.strip === undefined || this.strip === null) {
            this.strip = bar;
            this.root.appendChild(bar);
        } else {
            this.root.replaceChild(bar, this.strip);
            this.strip = bar;
        }

        this.say(shown ? "" : this.config.emptyText, false);
    };

    PanelView.prototype.showTable = function (answer, ctx) {
        var columns = this.config.columns;
        var times = answer && answer.times ? answer.times : [];
        var self = this;

        if (this.table === null) {
            this.table = makeElement(this.document, "table", "chart-table");

            var head = makeElement(this.document, "thead");
            var headRow = makeElement(this.document, "tr");

            columns.forEach(function (column) {
                headRow.appendChild(makeElement(self.document, "th", "", column.label));
            });
            head.appendChild(headRow);
            this.table.appendChild(head);
            this.body = makeElement(this.document, "tbody");
            this.table.appendChild(this.body);
            this.root.appendChild(this.table);
        }

        var body = makeElement(this.document, "tbody");

        // The newest first: that is the one that is looked at.
        for (var row = times.length - 1; row >= 0; row--) {
            var tr = makeElement(this.document, "tr");

            columns.forEach(function (column) {
                var value = column.name === "time" ? times[row] : valueAt(answer, column.name, row);
                var text = value === null ? DASH : formatStat(column.format, value, ctx);

                tr.appendChild(makeElement(self.document, "td", value === null ? "empty" : "", text));
            });
            body.appendChild(tr);
        }

        this.table.replaceChild(body, this.body);
        this.body = body;
        this.say(times.length ? "" : "No data in this period.", false);
    };

    /**
     * The controls that the charts of a page share: the links that move the window, the range, and the unit of the temperatures,
     * and the window as text. Its group is set after it is made.
     */
    function Toolbar(env, root, options) {
        var self = this;

        this.env = env;
        this.document = env.document;
        this.group = null;
        this.root = root;
        this.rangeLinks = {};
        this.unitLinks = null;

        function link(text, title, onPress) {
            return makeLink(self.document, text, title, onPress);
        }

        this.bar = makeElement(this.document, "div", "chart-toolbar");
        this.previousLink = link("\u2039 Previous", "Show the period before this one", function () {
            self.group.previous();
        });
        this.bar.appendChild(this.previousLink);

        RANGES.forEach(function (range) {
            var rangeLink = link(range.label, "Show " + range.label, function () {
                self.group.selectRange(range.key);
            });

            self.rangeLinks[range.key] = rangeLink;
            self.bar.appendChild(rangeLink);
        });

        this.nextLink = link("Next \u203a", "Show the period after this one", function () {
            self.group.next();
        });
        this.nowLink = link("Now", "Show the latest data", function () {
            self.group.goToNow();
        });
        this.bar.appendChild(this.nextLink);
        this.bar.appendChild(this.nowLink);

        if (options.convertible) {
            this.unitLinks = {
                C: link("\u00b0C", "Show temperatures in Celsius", function () {
                    self.group.setUnit("C");
                }),
                F: link("\u00b0F", "Show temperatures in Fahrenheit", function () {
                    self.group.setUnit("F");
                })
            };
            this.unitLinks.C.className += " unit-first";
            this.bar.appendChild(this.unitLinks.C);
            this.bar.appendChild(this.unitLinks.F);
            this.setUnit(options.unit);
        }

        this.label = makeElement(this.document, "div", "chart-window");
        this.root.appendChild(this.bar);
        this.root.appendChild(this.label);
    }

    /** The unit that is shown is text, and the other is a link to it. */
    Toolbar.prototype.setUnit = function (unit) {
        if (!this.unitLinks) {
            return;
        }

        this.unitLinks.C.setAvailable(unit !== "C");
        this.unitLinks.F.setAvailable(unit !== "F");
    };

    Toolbar.prototype.setControls = function (controls) {
        var self = this;

        // The range that is shown is text, and the others are links to them.
        controls.ranges.forEach(function (range) {
            self.rangeLinks[range.key].setAvailable(!range.active);
        });

        this.previousLink.setAvailable(true);
        this.nextLink.setAvailable(controls.canNext);
        this.nowLink.setAvailable(controls.canNow);
        this.label.textContent = formatWindow(controls.from, controls.to, controls.timeZone, this.env.intl, this.env.now());
    };

    /** Reads a chart's description from its element. Returns null if it has none that can be used. */
    function readConfig(element) {
        var url = element.getAttribute("data-url");
        var series;

        try {
            series = JSON.parse(element.getAttribute("data-series") || "[]");
        } catch (error) {
            return null;
        }

        if (!url || !series.length) {
            return null;
        }

        return {
            url: url, defaultRange: element.getAttribute("data-default-range") || "24h", series: series,
            // Whether the number of steps of the axes is the one that leaves the least of the plot empty (see fitIntervals).
            fitAxes: element.getAttribute("data-fit-axes") === "true",
            // Whether each point is a day, which starts at its time, and is drawn over the middle of it.
            dayBars: element.getAttribute("data-day-bars") === "true"
        };
    }

    /**
     * Reads a panel's description from its element: data-url, and data-refresh in seconds for a live one, and for a table
     * data-columns. Returns null if it has none that can be used.
     */
    function readPanelConfig(element, kind) {
        var url = element.getAttribute("data-url");
        var refresh = element.getAttribute("data-refresh");
        var columns = null;

        if (!url) {
            return null;
        }

        if (kind === "strip") {
            return {
                url: url, kind: kind, columns: null, refreshMs: null, convertible: false,
                states: listOf(element.getAttribute("data-states"), STRIP_STATES),
                names: listOf(element.getAttribute("data-names"), STRIP_NAMES)
            };
        }

        if (kind === "markers") {
            return {
                url: url, kind: kind, columns: null, refreshMs: null, convertible: false,
                markerName: element.getAttribute("data-marker-name") || "Event",
                emptyText: element.getAttribute("data-empty-text") || ""
            };
        }

        if (kind === "table") {
            try {
                columns = JSON.parse(element.getAttribute("data-columns") || "[]");
            } catch (error) {
                return null;
            }

            if (!columns.length) {
                return null;
            }
        }

        return {
            url: url,
            kind: kind,
            columns: columns,
            refreshMs: refresh && Number(refresh) > 0 ? Number(refresh) * 1000 : null,
            // Whether it shows a temperature, which the unit links are for.
            convertible: kind === "table" ? columns.some(function (c) { return c.format === "temperature"; }) :
                element.querySelectorAll("[data-format=\"temperature\"]").length > 0
        };
    }

    /** XMLHttpRequest, since an older browser may have no fetch: a callback with (error text) or (null, the answer). */
    function request(global, url, callback) {
        var xhr = new global.XMLHttpRequest();

        xhr.open("GET", url, true);
        xhr.setRequestHeader("Accept", "application/json");
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) {
                return;
            }

            if (xhr.status !== 200) {
                callback(xhr.status === 0 ? "The server could not be reached." : "The data could not be loaded (" + xhr.status + ").");

                return;
            }

            try {
                callback(null, JSON.parse(xhr.responseText));
            } catch (error) {
                callback("The data could not be read.");
            }
        };
        xhr.send();
    }

    /** The side of a switch that an element is on, as {parent, view}, or null if it is on none of them. */
    function switchViewOf(group, element) {
        for (var node = element; node; node = node.parentNode) {
            for (var i = 0; i < group.switches.length; i++) {
                for (var c = 0; c < group.switches[i].children.length; c++) {
                    if (group.switches[i].children[c].element === node) {
                        return {parent: group.switches[i], view: group.switches[i].children[c].view};
                    }
                }
            }
        }

        return null;
    }

    /**
     * Draws every chart on the page, and fills its panels of numbers (class pmaas-stats, pmaas-table, pmaas-strip and pmaas-markers, and pmaas-switch for a place that has two things and shows one), with one set of controls for
     * them all: in the element with the class pmaas-chart-controls if the page has one, and otherwise before the first. Returns the
     * charts, which have their group as .group.
     */
    function start(env) {
        var document = env.document;
        var chartElements = document.querySelectorAll(".pmaas-chart");
        var statElements = document.querySelectorAll(".pmaas-stats");
        var tableElements = document.querySelectorAll(".pmaas-table");
        var stripElements = document.querySelectorAll(".pmaas-strip");
        var markerElements = document.querySelectorAll(".pmaas-markers");
        var switchElements = document.querySelectorAll(".pmaas-switch");
        var charts = [];
        var reason = libraryProblem(env.global);
        var chartParts = [];
        var panelParts = [];
        var i;

        for (i = 0; i < chartElements.length; i++) {
            var chartConfig = readConfig(chartElements[i]);

            if (chartConfig === null) {
                continue;
            }

            if (reason !== null) {
                new DomView(env, chartElements[i], chartConfig, "C").showError(reason);
            } else {
                chartParts.push({element: chartElements[i], config: chartConfig});
            }
        }

        [[statElements, "stats"], [tableElements, "table"], [stripElements, "strip"], [markerElements, "markers"]].forEach(function (kind) {
            for (var n = 0; n < kind[0].length; n++) {
                var panelConfig = readPanelConfig(kind[0][n], kind[1]);

                if (panelConfig !== null) {
                    panelParts.push({element: kind[0][n], config: panelConfig});
                }
            }
        });

        if (chartParts.length + panelParts.length === 0) {
            return charts;
        }

        var convertible = false;

        chartParts.forEach(function (part) {
            convertible = convertible || hasConvertible(part.config.series);
        });
        panelParts.forEach(function (part) {
            convertible = convertible || part.config.convertible;
        });

        var firstElement = chartParts.length ? chartParts[0].element : panelParts[0].element;
        var controlsRoot = document.querySelector ? document.querySelector(".pmaas-chart-controls") : null;

        if (!controlsRoot) {
            controlsRoot = makeElement(document, "div", "pmaas-chart-controls");
            firstElement.parentNode.insertBefore(controlsRoot, firstElement);
        }

        var group = new ChartGroup({
            now: env.now,
            setTimer: env.setTimer,
            clearTimer: env.clearTimer,
            isHidden: env.isHidden,
            defaultRange: chartParts.length ? chartParts[0].config.defaultRange : "24h",
            storage: env.storage
        });

        group.toolbar = new Toolbar(env, controlsRoot, {convertible: convertible, unit: group.unit});
        group.toolbar.group = group;

        for (i = 0; i < switchElements.length; i++) {
            var sw = group.addSwitch(switchElements[i], Number(switchElements[i].getAttribute("data-max-days")) || 3);
            var kids = switchElements[i].children || [];

            for (var k = 0; k < kids.length; k++) {
                var view = kids[k].getAttribute("data-view");

                if (view === "short" || view === "long") {
                    sw.children.push({element: kids[k], view: view});
                }
            }
        }

        chartParts.forEach(function (part) {
            var view = new DomView(env, part.element, part.config, group.unit);
            var chart = new Chart({
                request: env.request,
                width: function () {
                    return view.width();
                },
                view: view,
                config: part.config,
                window: group.window
            });

            chart.switchView = switchViewOf(group, part.element);
            group.add(chart);
            charts.push(chart);
        });

        panelParts.forEach(function (part) {
            var panel = new Panel({
                request: env.request,
                window: group.window,
                config: part.config,
                view: new PanelView({document: env.document, window: group.window}, part.element, part.config),
                now: env.now,
                intl: env.intl,
                setTimer: env.setTimer,
                clearTimer: env.clearTimer,
                isHidden: env.isHidden
            });

            panel.unit = group.unit;
            panel.switchView = panel.live ? null : switchViewOf(group, part.element);

            if (panel.live) {
                group.addLive(panel);
            } else {
                group.add(panel);
            }
        });

        charts.group = group;
        group.start();

        if (charts.length) {
            env.onResize(function () {
                charts.forEach(function (chart) {
                    chart.resize();
                });
            });
        }

        return charts;
    }

    var exported = {
        RANGES: RANGES,
        RangeWindow: RangeWindow,
        Chart: Chart,
        ChartGroup: ChartGroup,
        Toolbar: Toolbar,
        readUnit: readUnit,
        DomView: DomView,
        dataUrl: dataUrl,
        pointsFor: pointsFor,
        unitLabel: unitLabel,
        plotModel: plotModel,
        plotShape: plotShape,
        plotOptions: plotOptions,
        applyUnits: applyUnits,
        niceStep: niceStep,
        niceRange: niceRange,
        tickSplits: tickSplits,
        toFahrenheit: toFahrenheit,
        hasConvertible: hasConvertible,
        TICK_INTERVALS: TICK_INTERVALS,
        fitIntervals: fitIntervals,
        bitRateUnits: bitRateUnits,
        byteUnits: byteUnits,
        seriesPaths: seriesPaths,
        dayAxis: dayAxis,
        slotBar: slotBar,
        formatNote: formatNote,
        formatLongDay: formatLongDay,
        UNIT_KEY: UNIT_KEY,
        formatTime: formatTime,
        formatWindow: formatWindow,
        libraryProblem: libraryProblem,
        readConfig: readConfig,
        readPanelConfig: readPanelConfig,
        Panel: Panel,
        PanelView: PanelView,
        formatStat: formatStat,
        formatAgo: formatAgo,
        formatDays: formatDays,
        formatDuration: formatDuration,
        formatDay: formatDay,
        formatClock: formatClock,
        firstValue: firstValue,
        describeSeries: describeSeries,
        start: start
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = exported;
    }

    if (typeof document !== "undefined" && typeof global.window !== "undefined" && global === global.window) {
        var run = function () {
            var resizeTimer = null;

            start({
                document: document,
                global: global,
                intl: global.Intl,
                storage: (function () {
                    try {
                        return global.localStorage;
                    } catch (error) {
                        return null;
                    }
                })(),
                now: function () {
                    return new Date().getTime();
                },
                setTimer: function (fn, ms) {
                    return global.setTimeout(fn, ms);
                },
                clearTimer: function (id) {
                    global.clearTimeout(id);
                },
                request: function (url, callback) {
                    request(global, url, callback);
                },
                isHidden: function () {
                    return document.hidden === true;
                },
                onResize: function (handler) {
                    global.addEventListener("resize", function () {
                        global.clearTimeout(resizeTimer);
                        resizeTimer = global.setTimeout(handler, 150);
                    }, false);
                }
            });
        };

        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", run, false);
        } else {
            run();
        }
    }
})(typeof window !== "undefined" ? window : globalThis);
