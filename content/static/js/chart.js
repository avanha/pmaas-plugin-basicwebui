/*
 * The charts on the page of an entity. A page asks for one with an element like
 *
 *   <div class="pmaas-chart" data-url="/entity/<id>/data?source=climate" data-default-range="24h"
 *        data-series='[{"name":"temperature","label":"Temperature","color":"#e4572e","axis":"left"},
 *                      {"name":"humidity","label":"Humidity","color":"#2e86de","axis":"right"}]'></div>
 *
 * and this script draws it with uPlot: a line (or filled) series for each column of the data source's answer it has a
 * description for, on a left and a right axis, with links for the range (24 hours, 7 days, 30 days), for the window before and
 * after, and for now. The data comes from the data endpoint (see the entity history spec, 3.7): columnar JSON, UTC epoch seconds,
 * with null for a gap. A window that ends now refreshes itself (every minute on 24 hours, 5 minutes on 7 days, an hour on 30 days); one that ends earlier has nothing to refresh.
 *
 * A series that says "convert":"temperature" is in degrees Celsius from the server, and the chart has a button that shows it in Celsius or
 * Fahrenheit (Celsius until the browser chooses, and then the choice is kept in its storage). Each scale gets 5 equal, round steps
 * and every axis has a tick on each, so the right axis's ticks are on the left axis's grid lines.
 *
 * The times on the axes are in the time zone the server answered with (the server's own), so that they agree with the days it
 * grouped by, and in the browser's when the server named none.
 *
 * uPlot is loaded from a public CDN, at a pinned version that the browser checks against a hash (see UPLOT). If it cannot be
 * loaded, or does not run (it is written for newer browsers than this file is), the chart says so and offers the data as JSON.
 * Moving it to this plugin's own files is a change of the two addresses in UPLOT.
 *
 * Like page.js this is plain ES5, for the older browsers that are still on a wall somewhere, and the logic is in objects that
 * are given everything they use from outside, so that it can be tested with fakes: see js_test/chart_test.js.
 */
(function (global) {
    "use strict";

    var UPLOT = {
        version: "1.6.32",
        js: "https://cdn.jsdelivr.net/npm/uplot@1.6.32/dist/uPlot.iife.min.js",
        jsIntegrity: "sha384-Gx3t0zdBAuQOuvvmaLZj7HKEiSgWTAs+VdtNY7wt19QDPTDQjFIwAuXDj0zeN00c",
        css: "https://cdn.jsdelivr.net/npm/uplot@1.6.32/dist/uPlot.min.css",
        cssIntegrity: "sha384-IfV0B7MIOYuO95kO9G5ySKPz/85zqFNOAs8iy4tkK5zd9izhJAB8b7lHrwYqqmYE"
    };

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
                series.push({config: config, unit: unitLabel(column.unit)});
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

    /** The tick positions of a scale whose range is a niceRange: intervals + 1 evenly spaced, ends included. */
    function tickSplits(scaleMin, scaleMax, intervals) {
        var splits = [];

        for (var i = 0; i <= intervals; i++) {
            splits.push(tidy(scaleMin + (scaleMax - scaleMin) * i / intervals));
        }

        return splits;
    }

    /**
     * The model as it is shown: a series described as convert: "temperature" is in degrees Celsius from the server, and is converted
     * if the unit is "F". Each scale gets a range of TICK_INTERVALS round steps that covers its values, so that the axes, which have
     * as many ticks as that, have their ticks on the same lines.
     */
    function applyUnits(model, unit) {
        var data = [model.data[0]];
        var series = [];
        var bounds = {};

        for (var i = 0; i < model.series.length; i++) {
            var s = model.series[i];
            var values = model.data[i + 1];
            var converted = s.config.convert === "temperature" && unit === "F";
            var shownValues = values;

            if (converted) {
                shownValues = values.map(function (v) {
                    return v === null || v === undefined ? null : toFahrenheit(v);
                });
            }

            data.push(shownValues);
            series.push({config: s.config, unit: converted ? "\u00b0F" : s.unit});

            var scale = s.config.scale || s.config.name;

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

        for (var name in bounds) {
            if (Object.prototype.hasOwnProperty.call(bounds, name)) {
                ranges[name] = niceRange(bounds[name].min, bounds[name].max, TICK_INTERVALS);
            }
        }

        return {empty: model.empty, data: data, series: series, timeZone: model.timeZone, ranges: ranges};
    }

    function hasConvertible(seriesConfigs) {
        for (var i = 0; i < seriesConfigs.length; i++) {
            if (seriesConfigs[i].convert === "temperature") {
                return true;
            }
        }

        return false;
    }

    /**
     * Shows a window of data and lets it be moved. It does not draw: it asks its view to.
     *
     * env: now(), setTimer(fn, ms), clearTimer(id), request(url, callback(error, answer)), isHidden(), width() (of the plot, for
     * how many points to ask for),
     * view, and config {url, defaultRange, series}.
     *
     * view: setControls({range, ranges, canNext, canNow, label}), showData(model, fromMs, toMs), showEmpty(), showError(text), busy(bool).
     */
    function Chart(env) {
        this.env = env;
        this.window = new RangeWindow(env.now, env.config.defaultRange);
        this.sequence = 0;
        this.timer = null;
        this.model = null;
    }

    Chart.prototype.start = function () {
        this.load(false);
    };

    Chart.prototype.stop = function () {
        this.cancelTimer();
        this.sequence++;
    };

    Chart.prototype.cancelTimer = function () {
        if (this.timer !== null) {
            this.env.clearTimer(this.timer);
            this.timer = null;
        }
    };

    Chart.prototype.controls = function () {
        var ranges = [];

        for (var i = 0; i < RANGES.length; i++) {
            ranges.push({key: RANGES[i].key, label: RANGES[i].label, active: RANGES[i].key === this.window.range.key});
        }

        return {
            ranges: ranges,
            canNext: !this.window.atNow(),
            canNow: !this.window.atNow(),
            from: this.window.from(),
            to: this.window.to(),
            timeZone: this.model ? this.model.timeZone : null
        };
    };

    /**
     * Asks for the data of the window. Only the newest request counts: an answer to an older one, which the page has moved on
     * from, is dropped. silent is a refresh, which does not blank what is shown while it waits.
     */
    Chart.prototype.load = function (silent) {
        var self = this;
        var sequence = ++this.sequence;
        var fromMs = this.window.from();
        var toMs = this.window.to();

        this.cancelTimer();
        this.env.view.setControls(this.controls());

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

            self.env.view.setControls(self.controls());
            self.scheduleRefresh();
        });
    };

    /** A window that ends now is refreshed at the interval of its range; one that ended earlier has nothing new in it. */
    Chart.prototype.scheduleRefresh = function () {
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
                self.load(true);
            }
        }, this.window.range.refreshMs);
    };

    Chart.prototype.selectRange = function (key) {
        this.window.setRange(key);
        this.load(false);
    };

    Chart.prototype.previous = function () {
        this.window.previous();
        this.load(false);
    };

    Chart.prototype.next = function () {
        this.window.next();
        this.load(false);
    };

    Chart.prototype.goToNow = function () {
        this.window.goToNow();
        this.load(false);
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

    /** "Dec 27, 10:00 AM \u2013 Dec 28, 10:00 AM", with the year when the window is not within this year. */
    function formatWindow(fromMs, toMs, timeZone, intl, nowMs) {
        var thisYear = new Date(nowMs).getFullYear();
        var withYear = new Date(fromMs).getFullYear() !== thisYear || new Date(toMs).getFullYear() !== thisYear;

        return formatTime(fromMs, timeZone, intl, withYear) + " \u2013 " + formatTime(toMs, timeZone, intl, withYear);
    }

    /** Loads uPlot's stylesheet and script, and says whether it could be used: done(null) or done(reason). */
    function loadUPlot(env, done) {
        var document = env.document;

        if (typeof env.global.uPlot === "function") {
            done(null);

            return;
        }

        var link = document.createElement("link");

        link.rel = "stylesheet";
        link.href = UPLOT.css;
        link.integrity = UPLOT.cssIntegrity;
        link.crossOrigin = "anonymous";
        document.head.appendChild(link);

        var script = document.createElement("script");
        var finished = false;

        function finish(reason) {
            if (!finished) {
                finished = true;
                done(reason);
            }
        }

        script.src = UPLOT.js;
        script.integrity = UPLOT.jsIntegrity;
        script.crossOrigin = "anonymous";
        script.onload = function () {
            // A script that a browser cannot parse still "loads".
            finish(typeof env.global.uPlot === "function" ? null : "The chart library does not run in this browser.");
        };
        script.onerror = function () {
            finish("The chart library could not be loaded.");
        };
        document.head.appendChild(script);
    }

    /** The text of a series in the tooltip: its name, and its value at the cursor with its unit. */
    function describeSeries(series, value) {
        if (value === null || value === undefined) {
            return series.config.label + ": \u2014";
        }

        return series.config.label + ": " + (Math.round(value * 10) / 10) + series.unit;
    }

    /** The options uPlot is built with for a model, and the size it has. */
    function plotOptions(uPlot, model, width, window, hooks, holder) {
        // The model that is current, which a plot that is given new data keeps reading its ranges from.
        var current = holder || {model: model};
        var series = [{}];
        var axes = [{stroke: "#555", grid: {stroke: "#00000014"}}];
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
                fill: s.config.style === "area" ? s.config.color + "26" : undefined,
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
                            return tickSplits(scaleMin, scaleMax, TICK_INTERVALS);
                        },
                        size: 56,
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

    /** The page's elements for one chart, and what the Chart tells them to show. */
    function DomView(env, root, config) {
        this.env = env;
        this.document = env.document;
        this.root = root;
        this.config = config;
        this.plot = null;
        this.shape = null;
        this.model = null;
        // The window on the time axis, which the plot reads each time it scales, so that it is one object for as long as the plot lives.
        this.bounds = {fromMs: 0, toMs: 0};
        this.chart = null;
        // What the plot reads its ranges from, as it is shown (see applyUnits), and the model as the server sent it.
        this.holder = {model: null};
        this.raw = null;
        this.unit = this.readUnit();
        this.build();
    }

    /** The temperature unit this browser shows, "C" unless it chose "F". */
    DomView.prototype.readUnit = function () {
        try {
            return this.env.storage && this.env.storage.getItem(UNIT_KEY) === "F" ? "F" : "C";
        } catch (error) {
            return "C";
        }
    };

    DomView.prototype.saveUnit = function () {
        try {
            if (this.env.storage) {
                this.env.storage.setItem(UNIT_KEY, this.unit);
            }
        } catch (error) {
            // Kept for as long as the page lives.
        }
    };

    /** Shows the temperatures in the unit, "C" or "F", and the data that is on the chart again in it. */
    DomView.prototype.setUnit = function (unit) {
        if (unit === this.unit) {
            return;
        }

        this.unit = unit;
        this.saveUnit();
        this.updateUnitLinks();

        if (this.raw !== null) {
            this.showData(this.raw, this.bounds.fromMs, this.bounds.toMs);
        }
    };

    /** The unit that is shown is text, and the other is a link to it. */
    DomView.prototype.updateUnitLinks = function () {
        if (!this.unitLinks) {
            return;
        }

        this.unitLinks.C.setAvailable(this.unit !== "C");
        this.unitLinks.F.setAvailable(this.unit !== "F");
    };

    /** How wide the plot can be: the width of the element it is drawn in, or of the chart if that has none yet. */
    DomView.prototype.width = function () {
        return this.surface.clientWidth || this.root.clientWidth || 0;
    };

    DomView.prototype.element = function (tag, className, text) {
        var element = this.document.createElement(tag);

        if (className) {
            element.className = className;
        }

        if (text !== undefined) {
            element.appendChild(this.document.createTextNode(text));
        }

        return element;
    };

    DomView.prototype.build = function () {
        var self = this;

        this.toolbar = this.element("div", "chart-toolbar");
        this.rangeLinks = {};
        this.previousLink = this.link("\u2039 Previous", "Show the period before this one", function () {
            self.chart.previous();
        });
        this.toolbar.appendChild(this.previousLink);

        RANGES.forEach(function (range) {
            var link = self.link(range.label, "Show " + range.label, function () {
                self.chart.selectRange(range.key);
            });

            self.rangeLinks[range.key] = link;
            self.toolbar.appendChild(link);
        });

        this.nextLink = this.link("Next \u203a", "Show the period after this one", function () {
            self.chart.next();
        });
        this.nowLink = this.link("Now", "Show the latest data", function () {
            self.chart.goToNow();
        });
        this.toolbar.appendChild(this.nextLink);
        this.toolbar.appendChild(this.nowLink);

        if (hasConvertible(this.config.series)) {
            this.unitLinks = {
                C: this.link("\u00b0C", "Show temperatures in Celsius", function () {
                    self.setUnit("C");
                }),
                F: this.link("\u00b0F", "Show temperatures in Fahrenheit", function () {
                    self.setUnit("F");
                })
            };
            this.unitLinks.C.className += " unit-first";
            this.toolbar.appendChild(this.unitLinks.C);
            this.toolbar.appendChild(this.unitLinks.F);
            this.updateUnitLinks();
        }

        this.label = this.element("div", "chart-window");
        this.message = this.element("div", "chart-message");
        this.surface = this.element("div", "chart-surface");
        this.tooltip = this.element("div", "chart-tooltip");
        this.tooltip.style.display = "none";

        this.root.appendChild(this.toolbar);
        this.root.appendChild(this.label);
        this.root.appendChild(this.message);
        this.root.appendChild(this.surface);
    };

    /**
     * A plain link that does something on the page. It can be made unavailable, which leaves its text where it is and takes the link
     * away: it has no address, is not in the tab order, and a press does nothing.
     */
    DomView.prototype.link = function (text, title, onPress) {
        var link = this.element("a", "chart-link", text);

        link.available = true;
        link.setAttribute("title", title);
        link.setAttribute("role", "link");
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
    };

    DomView.prototype.setControls = function (controls) {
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
        model = applyUnits(model, this.unit);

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

        this.plot = new this.env.global.uPlot(
            plotOptions(this.env.global.uPlot, model, this.width(), window, hooks, this.holder), model.data, this.surface);
        this.shape = shape;
        this.plot.over.appendChild(this.tooltip);
    };

    /** The tooltip follows the cursor and says the time and the value of each series at it. */
    DomView.prototype.updateTooltip = function (u) {
        var index = u.cursor.idx;

        if (index === null || index === undefined || !this.model) {
            this.tooltip.style.display = "none";

            return;
        }

        var lines = [formatTime(this.model.data[0][index] * 1000, this.model.timeZone, this.env.intl, true)];

        for (var i = 0; i < this.model.series.length; i++) {
            lines.push(describeSeries(this.model.series[i], this.model.data[i + 1][index]));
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

        return {url: url, defaultRange: element.getAttribute("data-default-range") || "24h", series: series};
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

    /** Draws every chart on the page. */
    function start(env) {
        var elements = env.document.querySelectorAll(".pmaas-chart");

        if (!elements.length) {
            return [];
        }

        var charts = [];

        loadUPlot(env, function (reason) {
            for (var i = 0; i < elements.length; i++) {
                var config = readConfig(elements[i]);

                if (config === null) {
                    continue;
                }

                var view = new DomView(env, elements[i], config);

                if (reason !== null) {
                    view.showError(reason + " The data is available as JSON.");
                    continue;
                }

                var chart = new Chart({
                    now: env.now,
                    setTimer: env.setTimer,
                    clearTimer: env.clearTimer,
                    request: env.request,
                    isHidden: env.isHidden,
                    width: function () {
                        return view.width();
                    },
                    view: view,
                    config: config
                });

                view.chart = chart;
                charts.push(chart);
                chart.start();
            }

            env.onResize(function () {
                charts.forEach(function (chart) {
                    chart.env.view.resize();
                });
            });
        });

        return charts;
    }

    var exported = {
        UPLOT: UPLOT,
        RANGES: RANGES,
        RangeWindow: RangeWindow,
        Chart: Chart,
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
        UNIT_KEY: UNIT_KEY,
        formatTime: formatTime,
        formatWindow: formatWindow,
        loadUPlot: loadUPlot,
        readConfig: readConfig,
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
