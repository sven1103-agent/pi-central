import DefaultTheme from "vitepress/theme";
import "./custom.css";

/**
 * The default VitePress theme, restyled with Pi Central's own tokens.
 *
 * No component is replaced. The site's job is to render the manual that already exists in
 * `website/docs`, and the manual's own convention (`website/README.md`) is that a page is prose, a
 * table and a fenced block. A hand-built theme would be a second design system to keep in step with
 * the app for no reader benefit; a token override makes the site look like the product it documents
 * while the theme keeps its search, outline, sidebar and accessibility behaviour.
 */
export default DefaultTheme;
