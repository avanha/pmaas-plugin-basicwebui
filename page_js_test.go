package basicwebui

import (
	"github.com/avanha/pmaas-spi"
	"os"
	"os/exec"
	"strings"
	"testing"
)

// The page's script (reload when idle, the critical-alert chime) is tested in node, with fakes for the clock, storage
// and sound. Skipped where node isn't installed.
func TestPageScript(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node isn't installed")
	}

	out, err := exec.Command(node, "js_test/page_test.js").CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}

// The chart script (the range window, refreshing, what is plotted) is tested in node as well.
func TestChartScript(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node isn't installed")
	}

	out, err := exec.Command(node, "js_test/chart_test.js").CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}

// The masonry script's placing is tested in node as well.
func TestMasonryScript(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node isn't installed")
	}

	out, err := exec.Command(node, "js_test/masonry_test.js").CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}

func TestMasonryScript_IsServedAndOnlyForThePagesThatAskForMasonry(t *testing.T) {
	if _, err := contentFS.ReadFile("content/static/" + masonryScript); err != nil {
		t.Fatal(err)
	}

	for _, script := range ListTemplate.Scripts {
		if script == masonryScript {
			t.Errorf("every page is sent the masonry script")
		}
	}

	out := renderLayout(t, listData{Title: "Page", Scripts: append(append([]string{}, ListTemplate.Scripts...), masonryScriptPath(assetPaths{}))})
	if !strings.Contains(out, `<script src="/plugins-assets/basicwebui/js/masonry.js" defer></script>`) {
		t.Errorf("the script isn't included when asked for:\n%s", out)
	}
}

func TestLayout_RefreshesWithoutScriptOnlyInNoscript(t *testing.T) {
	out := renderLayout(t, listData{Title: "Page"})

	if !strings.Contains(out, `<noscript><meta http-equiv="refresh" content="30"></noscript>`) {
		t.Fatalf("the refresh should be a fallback for when scripts are off:\n%s", out)
	}

	if strings.Count(out, "http-equiv=\"refresh\"") != 1 {
		t.Fatalf("expected a single refresh:\n%s", out)
	}
}

func TestLayout_IncludesTheScripts(t *testing.T) {
	out := renderLayout(t, listData{Title: "Page", Scripts: ListTemplate.Scripts})

	if !strings.Contains(out, `<script src="js/page.js" defer></script>`) {
		t.Fatalf("the page script isn't included:\n%s", out)
	}
}

func TestListTemplate_ServesItsScripts(t *testing.T) {
	if len(ListTemplate.Scripts) == 0 {
		t.Fatal("no scripts")
	}

	for _, script := range ListTemplate.Scripts {
		if _, err := contentFS.ReadFile("content/static/" + script); err != nil {
			t.Errorf("%s: %v", script, err)
		}
	}
}

// assetPaths stands in for the container's idea of where this plugin's assets are.
type assetPaths struct{ spi.IPMAASContainer }

func (assetPaths) AssetFullPath(relativePath string) string {
	return spi.PluginAssetPrefix + "basicwebui/" + relativePath
}

// The page that has masonry belongs to another plugin, whose own routes answer anything under them with its page. A relative path to
// the script would be asked of that plugin and come back as HTML, so the script has to be addressed as this plugin's asset.
func TestMasonryScriptPath_IsAbsoluteSoItIsNotAskedOfThePageThatHasIt(t *testing.T) {
	got := masonryScriptPath(assetPaths{})

	if !strings.HasPrefix(got, "/") || got != "/plugins-assets/basicwebui/js/masonry.js" {
		t.Errorf("got %q", got)
	}
}

func TestDetailPage_HasTheChartScriptAndStylesAndDoesNotReload(t *testing.T) {
	for _, name := range []string{"js/chart.js", "css/chart.css", "uplot/uPlot.iife.min.js", "uplot/uPlot.min.css", "uplot/LICENSE", "uplot/SOURCE"} {
		if _, err := contentFS.ReadFile("content/static/" + name); err != nil {
			t.Fatal(err)
		}
	}

	if !strings.Contains(strings.Join(DetailTemplate.Scripts, " "), "js/chart.js") ||
		!strings.Contains(strings.Join(DetailTemplate.Styles, " "), "css/chart.css") {
		t.Errorf("the detail page is not sent the chart's script and styles: %v %v", DetailTemplate.Scripts, DetailTemplate.Styles)
	}

	template, err := contentFS.ReadFile("content/templates/entity_detail.htmlt")
	if err != nil || !strings.Contains(string(template), "data-no-reload") {
		t.Errorf("the detail page must opt out of the idle reload: %v", err)
	}
}

func TestDetailPage_LoadsUPlotFromItsOwnFilesBeforeTheChartScript(t *testing.T) {
	scripts := DetailTemplate.Scripts
	uplot, chart := -1, -1

	for i, script := range scripts {
		switch script {
		case "uplot/uPlot.iife.min.js":
			uplot = i
		case "js/chart.js":
			chart = i
		}
	}

	if uplot < 0 || chart < 0 || uplot > chart {
		t.Errorf("uPlot is loaded first: %v", scripts)
	}

	if !strings.Contains(strings.Join(DetailTemplate.Styles, " "), "uplot/uPlot.min.css") {
		t.Errorf("uPlot's styles: %v", DetailTemplate.Styles)
	}

	source, err := os.ReadFile("content/static/js/chart.js")

	if err != nil || strings.Contains(string(source), "cdn.") || strings.Contains(string(source), "https://") {
		t.Errorf("the chart script loads nothing from elsewhere: %v", err)
	}
}
