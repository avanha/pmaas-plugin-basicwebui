package basicwebui

import (
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"text/template"

	"github.com/avanha/pmaas-spi"
)

type detailValue struct{ Reading string }

// engineContainer is a container with the template engine's behavior: a template is parsed from the plugin's content files, and its
// entry point is found by name, as the text template plugin does it.
type engineContainer struct {
	spi.IPMAASContainer

	renderer    spi.EntityRenderer
	rendererErr error
	noRenderer  bool
	askedFor    reflect.Type
}

func (c *engineContainer) GetTemplate(info *spi.TemplateInfo) (spi.CompiledTemplate, error) {
	content, err := fs.Sub(contentFS, "content")
	if err != nil {
		return spi.CompiledTemplate{}, err
	}

	root, err := template.New("unused_root").Funcs(info.FuncMap).ParseFS(content, info.Paths...)
	if err != nil {
		return spi.CompiledTemplate{}, err
	}

	entry := root.Lookup(info.Name)
	if entry == nil {
		return spi.CompiledTemplate{}, errors.New("no template named " + info.Name)
	}

	return spi.CompiledTemplate{Instance: entry, Styles: info.Styles, Scripts: info.Scripts}, nil
}

func (c *engineContainer) GetEntityDetailRenderer(entityType reflect.Type) (spi.EntityRenderer, bool, error) {
	c.askedFor = entityType

	return c.renderer, !c.noRenderer, c.rendererErr
}

func (c *engineContainer) GetMenu() []spi.MenuEntry {
	return []spi.MenuEntry{{Label: "Groups", Path: "/plugins/groups/"}}
}

func (c *engineContainer) AssetFullPath(relative string) string {
	return "/plugins-assets/basicwebui/" + relative
}

func newDetailPlugin(container spi.IPMAASContainer) *plugin {
	return &plugin{log: slog.New(slog.NewTextHandler(io.Discard, nil)), state: &state{container: container, alerts: newAlertIndicator()}}
}

func drawDetail(p *plugin, value any) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodGet, "/entity/e1", nil)
	recorder := httptest.NewRecorder()
	p.RenderDetail(recorder, request, spi.RenderDetailOptions{Title: "Hall Thermostat"},
		spi.EntityDetail{EntityId: "e1", Name: "Hall Thermostat", Value: value})

	return recorder
}

func goodRenderer() spi.EntityRenderer {
	return spi.EntityRenderer{
		RenderFunc: func(entity any) (string, error) {
			detail := entity.(spi.EntityDetail)

			return `<section class="mine" data-entity="` + detail.EntityId + `">` + detail.Value.(*detailValue).Reading + `</section>`, nil
		},
		Styles:  []string{"/plugins-assets/env/css/detail.css"},
		Scripts: []string{"/plugins-assets/env/js/detail.js"},
	}
}

func TestRenderDetail_DrawsTheRenderersBodyInTheLayoutWithItsStylesAndScripts(t *testing.T) {
	container := &engineContainer{renderer: goodRenderer()}
	response := drawDetail(newDetailPlugin(container), &detailValue{Reading: "21.5"})
	page := response.Body.String()

	if response.Code != http.StatusOK || !strings.HasPrefix(response.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("%d %v", response.Code, response.Header())
	}

	for _, want := range []string{
		`<title>Hall Thermostat</title>`,
		`<div class="title">Hall Thermostat</div>`,
		`<section class="mine" data-entity="e1">21.5</section>`,
		`href="/plugins-assets/env/css/detail.css"`,
		`src="/plugins-assets/env/js/detail.js"`,
		`css/entity_detail.css`,
		`/plugins/groups/`,
	} {
		if !strings.Contains(page, want) {
			t.Errorf("the page does not have %q:\n%s", want, page)
		}
	}

	if strings.Contains(page, "detail-back") || strings.Contains(page, "detail-nav") {
		t.Error("a detail page has no back link: the browser's navigation does that")
	}

	if strings.Contains(page, `<ol class="entity-list`) {
		t.Error("a detail page is not a list")
	}
}

func TestRenderDetail_FindsTheRendererByTheTypeAValueOrAPointerToItHas(t *testing.T) {
	container := &engineContainer{renderer: goodRenderer()}
	p := newDetailPlugin(container)

	drawDetail(p, &detailValue{Reading: "1"})

	if container.askedFor != reflect.TypeFor[detailValue]() {
		t.Errorf("a pointer is looked up by what it points to, as the list renderers are, got %v", container.askedFor)
	}
}

func TestRenderDetail_APageThatCannotBeMadeIsAnErrorAndNotHalfAPage(t *testing.T) {
	failing := spi.EntityRenderer{RenderFunc: func(any) (string, error) { return "", errors.New("secret template detail") }}

	for name, container := range map[string]*engineContainer{
		"no renderer":      {noRenderer: true},
		"renderer lookup":  {rendererErr: errors.New("secret factory failure")},
		"renderer failure": {renderer: failing},
	} {
		response := drawDetail(newDetailPlugin(container), &detailValue{})

		if response.Code != http.StatusInternalServerError || strings.Contains(response.Body.String(), "secret") ||
			strings.Contains(response.Body.String(), "<html") {
			t.Errorf("%s: %d %q", name, response.Code, response.Body.String())
		}
	}
}

// The template engine finds a template by its name, and caches it by name, so the detail page must not share the list's.
func TestDetailTemplate_HasItsOwnNameAndBothTemplatesLoad(t *testing.T) {
	if DetailTemplate.Name == ListTemplate.Name {
		t.Fatalf("both templates are called %q, which the template engine would confuse", DetailTemplate.Name)
	}

	container := &engineContainer{}

	for _, info := range []*spi.TemplateInfo{&ListTemplate, &DetailTemplate} {
		if _, err := container.GetTemplate(info); err != nil {
			t.Errorf("%s: %v", info.Name, err)
		}
	}
}
