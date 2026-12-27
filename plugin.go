package basicwebui

import (
	"bytes"
	"embed"
	"fmt"
	"github.com/avanha/pmaas-spi/logging"
	"html/template"
	"log/slog"
	"net/http"
	"reflect"
	"time"

	"github.com/avanha/pmaas-spi"
	"github.com/avanha/pmaas-spi/alert"
	"github.com/avanha/pmaas-spi/events"
)

//go:embed content/static content/templates
var contentFS embed.FS

// masonryScriptPath is where the browser fetches the masonry script from: the full path of this plugin's asset, since the page it is
// in belongs to another plugin, and a path relative to that page would be that plugin's own route (which answers anything under it with
// its page, so the script would arrive as HTML). The scripts of the templates are given this way too, by the container.
func masonryScriptPath(container spi.IPMAASContainer) string {
	return container.AssetFullPath(masonryScript)
}

// masonryScript places the cards by hand, in the browsers that don't have masonry in CSS. Pages that ask for masonry get it.
const masonryScript = "js/masonry.js"

var ListTemplate = spi.TemplateInfo{
	Name: "layout",
	FuncMap: template.FuncMap{
		"RenderItem": RenderItem,
	},
	Paths: []string{"templates/layout.htmlt", "templates/entity_list.htmlt"},
	// The icons first, from this plugin's own copy: every page uses them, so they mustn't depend on the internet.
	Styles: []string{"bootstrap-icons/bootstrap-icons.css", "css/entity_list.css", "css/nav.css"},
	// Reloads the page when it is idle, and chimes for critical alerts.
	Scripts: []string{"js/page.js"},
}

// serverStatusTemplate renders the status page's header (uptime/load/memory) - the "other
// stats" that show at the top, above the per-plugin entity list. Registered as the
// EntityRenderer for spi.ServerStatus (see Init), the same way pmaas-plugin-porkbun registers
// one for its own aggregate data.PluginStatus.
var serverStatusTemplate = spi.TemplateInfo{
	Name: "server_status",
	FuncMap: template.FuncMap{
		"FormatUptime": FormatUptime,
		"FormatBytes":  FormatBytes,
	},
	Paths:  []string{"templates/server_status.htmlt"},
	Styles: []string{"css/server_status.css"},
}

// pluginVersionTemplate renders one entity-list row per running plugin - registered as the
// EntityRenderer for spi.PluginVersion (see Init).
var pluginVersionTemplate = spi.TemplateInfo{
	Name:   "plugin_version",
	Paths:  []string{"templates/plugin_version.htmlt"},
	Styles: []string{"css/plugin_version.css"},
}

type state struct {
	container spi.IPMAASContainer

	// alerts is what the page header shows, from the alert console's summaries. Written on the plugin goroutine, read when pages are rendered.
	alerts             *alertIndicator
	receiverHandle     int
	receiverRegistered bool
}

type plugin struct {
	log   *slog.Logger
	state *state
}

type Plugin interface {
	spi.IPMAASPlugin
}

func NewPlugin(_ PluginConfig) Plugin {
	instance := &plugin{
		log: slog.New(slog.DiscardHandler),
		state: &state{
			container: nil,
			alerts:    newAlertIndicator(),
		},
	}

	return instance
}

// Implementation of spi.IPMAASRenderPlugin
var _ spi.IPMAASRenderPlugin = (*plugin)(nil)

func (p *plugin) ShortName() string {
	return "basicwebui"
}

// DetailTemplate is the page of a single entity: the same layout as the list, with the entity's detail renderer for the content.
//
// Its name is not "layout": the template engine finds a template's entry point by name and caches it by name, so a second
// template that was also called "layout" would be served the list's page, or the list would be served this one. The entry point
// here is its own, which calls the shared layout.
var DetailTemplate = spi.TemplateInfo{
	Name: "detail_layout",
	FuncMap: template.FuncMap{
		"RenderItem": RenderItem,
	},
	Paths:  []string{"templates/layout.htmlt", "templates/entity_detail.htmlt"},
	Styles: []string{"bootstrap-icons/bootstrap-icons.css", "css/entity_list.css", "css/nav.css", "uplot/uPlot.min.css", "css/entity_detail.css", "css/chart.css"},
	// uPlot comes before the script that uses it.
	Scripts: []string{"js/page.js", "uplot/uPlot.iife.min.js", "js/chart.js"},
}

func (p *plugin) Init(container spi.IPMAASContainer) {
	p.state.container = container
	p.log = logging.For(container)
	container.ProvideContentFS(&contentFS, "content")
	container.EnableStaticContent("static")

	container.RegisterEntityRenderer(
		reflect.TypeOf((*spi.ServerStatus)(nil)).Elem(),
		p.serverStatusRendererFactory)
	container.RegisterEntityRenderer(
		reflect.TypeOf((*spi.PluginVersion)(nil)).Elem(),
		p.pluginVersionRendererFactory)

	// The page that sets how much each component of the server logs, and the route it changes them with.
	container.AddRouteWithOptions(
		"",
		p.handleLogging,
		&spi.HttpHandlerOptions{SupportsXsrfValidation: true, MenuLabel: "Logging"})
	container.AddJsonRoute("logging/level", func() any { return &loggingLevelRequest{} }, p.handleLoggingLevel)
	container.RegisterEntityRenderer(
		reflect.TypeOf((*loggingLevels)(nil)).Elem(),
		p.loggingLevelsRendererFactory)

	// Non-fatal if another plugin already claimed the root status page - this plugin's own
	// server-wide status page is a nice-to-have, not something anything else here depends on.
	if err := container.ProvideRootStatusHandler(p.handleRootStatus); err != nil {
		p.log.Error("unable to register as the root status handler", "error", err)
	}
}

func (p *plugin) Start() {
	p.log.Info("starting")

	// The alert console publishes a summary whenever an alert is raised, cleared or acknowledged, and each time a
	// producer raises one again, so one missed before this point is made good soon enough.
	handle, err := p.state.container.RegisterEventReceiver(alert.SummaryPredicate, p.onAlertEvent)
	if err != nil {
		p.log.Error("unable to register for alert events, so the page header won't show them", "error", err)

		return
	}

	p.state.receiverHandle = handle
	p.state.receiverRegistered = true
}

// onAlertEvent runs on the plugin goroutine.
func (p *plugin) onAlertEvent(eventInfo *events.EventInfo) error {
	p.state.alerts.apply(eventInfo.Event)

	return nil
}

func (p *plugin) Stop() chan func() {
	p.log.Info("stopping")

	if p.state.receiverRegistered {
		p.state.receiverRegistered = false

		if err := p.state.container.DeregisterEventReceiver(p.state.receiverHandle); err != nil {
			p.log.Error("unable to deregister the alert event receiver", "error", err)
		}
	}

	return p.state.container.ClosedCallbackChannel()
}

type listData struct {
	CurrentTime time.Time
	Title       string
	TitleSuffix string
	Header      *itemValueAndRenderer
	Items       []*itemValueAndRenderer
	Styles      []string
	Scripts     []string
	Menu        []spi.MenuEntry
	CurrentPath string

	// Masonry is whether the items are laid out as a masonry (see spi.RenderListOptions.Masonry).
	Masonry bool

	// Alerts is nil when no alert is active.
	Alerts *alertSummary
}

type itemValueAndRenderer struct {
	Value    any
	Renderer spi.EntityRenderFunc
}

func (i *itemValueAndRenderer) IsPresent() bool {
	return i.Value != nil
}

func RenderItem(item itemValueAndRenderer) (string, error) {
	return item.Renderer(item.Value)
}

type renderContext struct {
	rendererMap map[reflect.Type]spi.EntityRenderer
	styles      []string
	scripts     []string
}

func (c *renderContext) init(compiledTemplate spi.CompiledTemplate) {
	c.rendererMap = make(map[reflect.Type]spi.EntityRenderer)
	c.styles = append(
		make([]string, 0, len(compiledTemplate.Styles)+25),
		compiledTemplate.Styles...)
	c.scripts = append(
		make([]string, 0,
			len(compiledTemplate.Scripts)+25), compiledTemplate.Scripts...)
}

func (c *renderContext) appendStyles(styles []string) {
	c.styles = append(c.styles, styles...)
}

func (c *renderContext) appendScripts(scripts []string) {
	c.scripts = append(c.scripts, scripts...)
}

func (p *plugin) RenderList(
	w http.ResponseWriter, r *http.Request, options spi.RenderListOptions, items []interface{}) {
	currentTime := time.Now()
	compiledTemplate, err := p.state.container.GetTemplate(&ListTemplate)

	if err != nil {
		panic(fmt.Sprintf("Unable to load list template: %v", err))
	}

	ctx := renderContext{}
	ctx.init(compiledTemplate)

	// The script that does masonry where the browser can't (see masonry.js) is only sent to the pages that ask for it.
	if options.Masonry {
		ctx.appendScripts([]string{masonryScriptPath(p.state.container)})
	}

	wrappedHeaderItem := itemValueAndRenderer{}

	if options.Header != nil {
		wrappedHeaderItem.Renderer = p.getRenderer(options.Header, &ctx).RenderFunc
		wrappedHeaderItem.Value = options.Header
	}

	wrappedItems := make([]*itemValueAndRenderer, len(items))

	for i, item := range items {
		wrappedItems[i] = &itemValueAndRenderer{
			Value:    item,
			Renderer: p.getRenderer(item, &ctx).RenderFunc,
		}
	}

	data := listData{
		CurrentTime: currentTime,
		Title:       options.Title,
		TitleSuffix: options.TitleSuffix,
		Header:      &wrappedHeaderItem,
		Items:       wrappedItems,
		Styles:      ctx.styles,
		Scripts:     ctx.scripts,
		Menu:        p.state.container.GetMenu(),
		CurrentPath: r.URL.Path,
		Masonry:     options.Masonry,
		Alerts:      p.state.alerts.current(),
	}

	if data.Title == "" {
		data.Title = "Entity List"
	}

	err = compiledTemplate.Instance.Execute(w, data)

	if err != nil {
		panic(fmt.Sprintf("Unable to execute list template: %v", err))
	}
}

type detailData struct {
	CurrentTime time.Time
	Title       string
	TitleSuffix string
	Body        *itemValueAndRenderer
	Styles      []string
	Scripts     []string
	Menu        []spi.MenuEntry
	CurrentPath string

	// Alerts is nil when no alert is active.
	Alerts *alertSummary
}

// RenderDetail draws the page of a single entity: the layout of the list pages around the body its type's detail renderer makes.
// The page is made whole before anything is written, so a renderer that fails gives an error page and not half of a page.
func (p *plugin) RenderDetail(
	w http.ResponseWriter, r *http.Request, options spi.RenderDetailOptions, detail spi.EntityDetail) {
	renderer, found, err := p.state.container.GetEntityDetailRenderer(valueTypeOf(detail.Value))

	if err != nil || !found {
		p.log.Error("no detail renderer for an entity's page", "id", detail.EntityId, "found", found, "error", err)
		http.Error(w, "unable to make the page", http.StatusInternalServerError)

		return
	}

	compiledTemplate, err := p.state.container.GetTemplate(&DetailTemplate)

	if err != nil {
		p.log.Error("unable to load the detail template", "error", err)
		http.Error(w, "unable to make the page", http.StatusInternalServerError)

		return
	}

	ctx := renderContext{}
	ctx.init(compiledTemplate)
	ctx.appendStyles(renderer.Styles)
	ctx.appendScripts(renderer.Scripts)

	title := options.Title

	if title == "" {
		title = detail.Name
	}

	data := detailData{
		CurrentTime: time.Now(),
		Title:       title,
		Body:        &itemValueAndRenderer{Value: detail, Renderer: renderer.RenderFunc},
		Styles:      ctx.styles,
		Scripts:     ctx.scripts,
		Menu:        p.state.container.GetMenu(),
		CurrentPath: r.URL.Path,
		Alerts:      p.state.alerts.current(),
	}

	var page bytes.Buffer

	if err := compiledTemplate.Instance.Execute(&page, data); err != nil {
		p.log.Error("unable to execute the detail template", "id", detail.EntityId, "error", err)
		http.Error(w, "unable to make the page", http.StatusInternalServerError)

		return
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")

	if _, err := w.Write(page.Bytes()); err != nil {
		p.log.Warn("unable to write the detail page", "id", detail.EntityId, "error", err)
	}
}

// valueTypeOf is the type a view value is rendered by: the type of what it points to, as the list renderers' are.
func valueTypeOf(value any) reflect.Type {
	valueType := reflect.TypeOf(value)

	if valueType != nil && valueType.Kind() == reflect.Ptr {
		return valueType.Elem()
	}

	return valueType
}

// handleRootStatus is registered via ProvideRootStatusHandler (see Init) as the server's root
// ("/") page. It renders status the same "header + entity list" way any other plugin's own
// status page does (see e.g. pmaas-plugin-nestthermostat/porkbun's list routes): the
// server-wide stats (uptime/load/memory) as the header, and one entity-list row per plugin -
// calling RenderList directly, rather than via IPMAASContainer.RenderList, since this plugin
// already is the one IPMAASRenderPlugin that call would end up dispatching to.
func (p *plugin) handleRootStatus(w http.ResponseWriter, r *http.Request, status spi.ServerStatus) {
	pluginItems := make([]interface{}, len(status.Plugins))

	for i := range status.Plugins {
		pluginItems[i] = &status.Plugins[i]
	}

	p.RenderList(w, r, spi.RenderListOptions{
		Title:       "PMAAS Status",
		TitleSuffix: assemblyTitleSuffix(status),
		Header:      &status,
	}, pluginItems)
}

// assemblyTitleSuffix renders the running assembly's name/version (e.g.
// "(pmaas-assembly-demo (devel), commit 2026-09-29 03:18 UTC)") for display next to the root
// status page's title - see spi.ServerStatus.AssemblyName/AssemblyVersion/CommitTime and
// spi.RenderListOptions.TitleSuffix (rendered smaller/muted, since this can be an arbitrarily
// long string). Returns "" when AssemblyName/AssemblyVersion are empty, e.g. a binary built
// without module build info; the commit time is appended only when available (see
// ServerStatus.CommitTime) and is especially useful as a freshness signal exactly when
// AssemblyVersion is "(devel)" rather than a real tag - this project's own development builds,
// via its go.work file, always report "(devel)" for every workspace-local module regardless of
// whether the source repository itself has been tagged.
func assemblyTitleSuffix(status spi.ServerStatus) string {
	if status.AssemblyName == "" || status.AssemblyVersion == "" {
		return ""
	}

	suffix := fmt.Sprintf("(%s %s", status.AssemblyName, status.AssemblyVersion)

	if !status.CommitTime.IsZero() {
		suffix += fmt.Sprintf(", commit %s", status.CommitTime.Format("2006-01-02 15:04 MST"))
	}

	return suffix + ")"
}

func (p *plugin) serverStatusRendererFactory() (spi.EntityRenderer, error) {
	return spi.TemplateBasedRendererFactory(
		p.state.container,
		&serverStatusTemplate,
		func(entity any) bool {
			_, ok := entity.(*spi.ServerStatus)
			return ok
		},
		fmt.Sprintf("%T", (*spi.ServerStatus)(nil)))
}

func (p *plugin) pluginVersionRendererFactory() (spi.EntityRenderer, error) {
	return spi.TemplateBasedRendererFactory(
		p.state.container,
		&pluginVersionTemplate,
		func(entity any) bool {
			_, ok := entity.(*spi.PluginVersion)
			return ok
		},
		fmt.Sprintf("%T", (*spi.PluginVersion)(nil)))
}

// FormatUptime renders d the way the server status page wants it: the largest couple of
// non-zero units only (e.g. "3d 4h", not "3d 4h 12m 9s") - exact seconds-level precision on an
// uptime counter isn't useful to a person reading the page.
func FormatUptime(d time.Duration) string {
	d = d.Round(time.Minute)
	days := d / (24 * time.Hour)
	d -= days * 24 * time.Hour
	hours := d / time.Hour
	d -= hours * time.Hour
	minutes := d / time.Minute

	switch {
	case days > 0:
		return fmt.Sprintf("%dd %dh", days, hours)
	case hours > 0:
		return fmt.Sprintf("%dh %dm", hours, minutes)
	default:
		return fmt.Sprintf("%dm", minutes)
	}
}

// FormatBytes renders a byte count in the largest binary unit (KiB/MiB/...) that keeps the
// value at least 1, to one decimal place.
func FormatBytes(b uint64) string {
	const unit = 1024

	if b < unit {
		return fmt.Sprintf("%d B", b)
	}

	div, exp := uint64(unit), 0
	for n := b / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}

	return fmt.Sprintf("%.1f %ciB", float64(b)/float64(div), "KMGTPE"[exp])
}

func (p *plugin) getRenderer(item any, ctx *renderContext) spi.EntityRenderer {
	itemType := reflect.TypeOf(item)

	if itemType.Kind() == reflect.Ptr {
		itemType = reflect.ValueOf(item).Elem().Type()
	}

	renderer, ok := ctx.rendererMap[itemType]

	if !ok {
		var err error
		renderer, err = p.state.container.GetEntityRenderer(itemType)

		if err != nil {
			panic(fmt.Sprintf("unable to get renderer for item type %T: %v", itemType, err))
		}

		ctx.rendererMap[itemType] = renderer
		ctx.appendStyles(renderer.Styles)
		ctx.appendScripts(renderer.Scripts)
	}

	return renderer
}
