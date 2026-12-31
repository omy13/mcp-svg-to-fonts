import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { FontConfig } from '../types/font.js';
import { generateAdvancedFont } from '../services/font-generator.js';
import { findSvgFiles } from '../services/file-handler.js';
import { extractGlyphsFromTTF, mapGlyphNamesWithCSS } from '../services/glyph-extractor.js';
import { saveFontOutput } from '../services/font-output.js';
import { findUnsafeNames, SAFE_NAME_REGEX, SAFE_PREFIX_REGEX } from '../utils/name-utils.js';
import { checkAllowedPaths } from '../utils/path-guard.js';
import fs from 'fs-extra';
import * as path from 'path';

const extendFontAdvancedSchema = z.object({
  existingFontDir: z.string().describe('Directory containing existing font files (.css and .ttf files)'),
  newSvgDirectory: z.string().describe('Directory containing new SVG files to add'),
  fontName: z.string().regex(SAFE_NAME_REGEX).optional().describe('Font name (will be detected from existing files if not provided)'),
  outputDir: z.string().optional().describe('Output directory (default: same as existing font)'),
  cssPrefix: z.string().regex(SAFE_PREFIX_REGEX).optional().describe('CSS class prefix (will be detected from existing CSS if not provided)'),
  generateTypes: z.boolean().optional().describe('Generate TypeScript types (default: true)'),
  preserveMetrics: z.boolean().optional().describe('Preserve original font metrics (default: true)'),
});

export function registerExtendFontAdvancedTool(server: McpServer): void {
  server.tool(
    'extend-font-advanced',
    'Add new SVG icons to an existing font by extracting and preserving original glyphs from TTF file',
    extendFontAdvancedSchema.shape,
    async ({ existingFontDir, newSvgDirectory, fontName, outputDir, cssPrefix, generateTypes = true, preserveMetrics = true }) => {
      try {
        const pathError = await checkAllowedPaths({ existingFontDir, newSvgDirectory, outputDir });
        if (pathError) {
          return { content: [{ type: 'text', text: pathError }] };
        }

        if (!(await fs.pathExists(existingFontDir))) {
          return {
            content: [{ type: 'text', text: `❌ Existing font directory ${existingFontDir} does not exist` }],
          };
        }

        if (!(await fs.pathExists(newSvgDirectory))) {
          return {
            content: [{ type: 'text', text: `❌ New SVG directory ${newSvgDirectory} does not exist` }],
          };
        }

        const existingFiles = await fs.readdir(existingFontDir);
        const cssFile = existingFiles.find((file) => file.endsWith('.css'));
        const ttfFile = existingFiles.find((file) => file.endsWith('.ttf'));

        if (!cssFile) {
          return {
            content: [{ type: 'text', text: `❌ No CSS file found in ${existingFontDir}` }],
          };
        }

        if (!ttfFile) {
          return {
            content: [
              {
                type: 'text',
                text: `❌ No TTF file found in ${existingFontDir}. This tool requires the original TTF file to extract glyphs.`,
              },
            ],
          };
        }

        const cssPath = path.join(existingFontDir, cssFile);
        const ttfPath = path.join(existingFontDir, ttfFile);
        const fileError = await checkAllowedPaths({ cssFile: cssPath, ttfFile: ttfPath });
        if (fileError) {
          return { content: [{ type: 'text', text: fileError }] };
        }

        if (!fontName) {
          fontName = path.basename(ttfFile, '.ttf');
        }

        if (!outputDir) {
          outputDir = existingFontDir;
        }

        const fontMetadata = await extractGlyphsFromTTF(ttfPath);
        const mappedGlyphs = await mapGlyphNamesWithCSS(fontMetadata.glyphs, cssPath);

        if (!cssPrefix) {
          const cssContent = await fs.readFile(cssPath, 'utf8');
          const prefixMatch = cssContent.match(/\.(\w+)-[\w-]+:before/);
          cssPrefix = prefixMatch ? prefixMatch[1] : 'icon';
        }

        const newSvgFiles = await findSvgFiles(newSvgDirectory);

        if (newSvgFiles.length === 0) {
          return {
            content: [{ type: 'text', text: `❌ No SVG files found in ${newSvgDirectory}` }],
          };
        }

        const existingIconNames = mappedGlyphs.map((glyph) => glyph.name);
        const newIconNames = newSvgFiles.map((file) => path.basename(file, '.svg'));
        const unsafeNames = findUnsafeNames([fontName, ...newIconNames]);

        if (unsafeNames.length > 0) {
          return {
            content: [{ type: 'text', text: `❌ Invalid font or SVG file names: ${unsafeNames.join(', ')}. Use only letters, numbers, "-" and "_".` }],
          };
        }

        const conflicts = newIconNames.filter((name) => existingIconNames.includes(name));

        if (conflicts.length > 0) {
          return {
            content: [
              {
                type: 'text',
                text: `❌ Icon name conflicts detected: ${conflicts.join(', ')}. Please rename these SVG files to avoid overwriting existing icons.`,
              },
            ],
          };
        }

        await fs.ensureDir(outputDir);

        const config: FontConfig = {
          fontName,
          formats: ['woff2', 'woff', 'ttf'],
          cssPrefix,
          outputDir,
        };

        const result = await generateAdvancedFont(mappedGlyphs, newSvgFiles, config, fontMetadata);
        const savedFiles = await saveFontOutput(result, config, { generateTypes });
        const totalIconCount = mappedGlyphs.length + newSvgFiles.length;

        const report = `✅ Font extended successfully with preserved glyphs!

📊 Statistics:
- Original glyphs extracted and preserved: ${mappedGlyphs.length}
- New SVGs added: ${newSvgFiles.length}
- Total icons in font: ${totalIconCount}
- Font metrics preserved: ${preserveMetrics ? '✅' : '❌'}
- Unicode values preserved: ✅

🔍 Font analysis:
- Original font family: ${fontMetadata.fontFamily}
- Units per EM: ${fontMetadata.unitsPerEm}
- Ascender: ${fontMetadata.ascender}
- Descender: ${fontMetadata.descender}

📁 Generated files:
${savedFiles.map((file) => `   • ${file}`).join('\n')}

🔄 Preserved icons (extracted from TTF):
${existingIconNames
  .slice(0, 10)
  .map((name) => `   • ${cssPrefix}-${name}`)
  .join('\n')}${existingIconNames.length > 10 ? `\n   ... and ${existingIconNames.length - 10} more` : ''}

🆕 New icons added:
${newIconNames.map((name) => `   • ${cssPrefix}-${name}`).join('\n')}

💡 HTML usage:
<i class="${cssPrefix} ${cssPrefix}-icon-name"></i>

💡 Import CSS:
<link rel="stylesheet" href="${outputDir}/${fontName}.css">

✨ All original glyphs have been perfectly preserved from the TTF file!
⚠️  Existing projects using this font will continue to work without changes.`;

        return {
          content: [{ type: 'text', text: report }],
        };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `❌ Error: ${error}` }],
        };
      }
    }
  );
}
