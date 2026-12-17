/**
 * Diagrams in notes are Mermaid: a ```mermaid fence in the Markdown, drawn
 * in place. Mermaid is big, so it loads the first time a note asks for a
 * diagram, and it is coloured to sit on the app's dark glass.
 */

type Mermaid = (typeof import("mermaid"))["default"];

let loading: Promise<Mermaid> | null = null;
let renders = 0;

function load(): Promise<Mermaid> {
  loading ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      fontFamily: '"Geist Variable", ui-sans-serif, system-ui, sans-serif',
      themeVariables: {
        darkMode: true,
        background: "transparent",
        primaryColor: "#1b2444",
        primaryTextColor: "#edf2ff",
        primaryBorderColor: "#5c7fc4",
        secondaryColor: "#172038",
        tertiaryColor: "#131a30",
        lineColor: "#8ea4d6",
        textColor: "#dfe7fb",
        mainBkg: "#1b2444",
        nodeBorder: "#5c7fc4",
        clusterBkg: "#121930",
        clusterBorder: "#33416b",
        titleColor: "#edf2ff",
        edgeLabelBackground: "#0f1528",
        noteBkgColor: "#2a2440",
        noteTextColor: "#edf2ff",
        noteBorderColor: "#6b5fa8",
        actorBkg: "#1b2444",
        actorBorder: "#5c7fc4",
        actorTextColor: "#edf2ff",
        signalColor: "#8ea4d6",
        signalTextColor: "#dfe7fb",
        labelBoxBkgColor: "#1b2444",
        labelBoxBorderColor: "#5c7fc4",
        labelTextColor: "#edf2ff",
        pie1: "#8cb8ff",
        pie2: "#5ee0a8",
        pie3: "#ffe08a",
        pie4: "#f0a6ca",
        pie5: "#b7a4ff",
        pie6: "#7fd6e8",
        pieTitleTextColor: "#edf2ff",
        pieSectionTextColor: "#06122b",
        pieLegendTextColor: "#dfe7fb",
        xyChart: {
          backgroundColor: "transparent",
          titleColor: "#edf2ff",
          xAxisLabelColor: "#b9c4de",
          xAxisTitleColor: "#b9c4de",
          xAxisTickColor: "#5a6686",
          xAxisLineColor: "#5a6686",
          yAxisLabelColor: "#b9c4de",
          yAxisTitleColor: "#b9c4de",
          yAxisTickColor: "#5a6686",
          yAxisLineColor: "#5a6686",
          plotColorPalette: "#8cb8ff, #5ee0a8, #ffe08a, #f0a6ca, #b7a4ff",
        },
      },
    });
    return mermaid;
  });
  return loading;
}

/** Draws Mermaid text as an SVG string; rejects with the parser's message when it can't. */
export async function renderMermaid(code: string): Promise<string> {
  const mermaid = await load();
  const id = `nt-mermaid-${++renders}`;
  try {
    const { svg } = await mermaid.render(id, code);
    return svg;
  } finally {
    // A failed render leaves its scratch element in the page.
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
  }
}
