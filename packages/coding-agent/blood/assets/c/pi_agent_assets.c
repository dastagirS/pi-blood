#include <stddef.h>
#include <stdint.h>
#include <string.h>

static const uint8_t page_html[] = {
#embed "../../../src/core/export-html/template.html"
};
static const uint8_t page_css[] = {
#embed "../../../src/core/export-html/template.css"
};
static const uint8_t page_js[] = {
#embed "../../../src/core/export-html/template.js"
};
static const uint8_t marked_js[] = {
#embed "../../../src/core/export-html/vendor/marked.min.js"
};
static const uint8_t marked_cjk_js[] = {
#embed "../../../src/core/export-html/vendor/marked-cjk-friendly.min.js"
};
static const uint8_t highlight_js[] = {
#embed "../../../src/core/export-html/vendor/highlight.min.js"
};
static const uint8_t changelog[] = {
#embed "../../../CHANGELOG.md"
};

static const struct {
    const uint8_t* data;
    size_t length;
} assets[] = {
    {page_html, sizeof page_html},
    {page_css, sizeof page_css},
    {page_js, sizeof page_js},
    {marked_js, sizeof marked_js},
    {marked_cjk_js, sizeof marked_cjk_js},
    {highlight_js, sizeof highlight_js},
    {changelog, sizeof changelog},
};

int64_t pi_agent_asset_read(int32_t index, uint8_t* out, size_t capacity) {
    if (index < 0 || (size_t)index >= sizeof assets / sizeof assets[0]) {
        return -1;
    }
    size_t length = assets[index].length;
    if (out && capacity >= length) {
        memcpy(out, assets[index].data, length);
    }
    return (int64_t)length;
}
