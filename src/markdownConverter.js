// src/markdownConverter.js

export function simpleHtmlToMarkdown(html, domain) {
  console.log("=== MARKDOWN CONVERSION DEBUG START ===");
  console.log("Converting HTML to Markdown using enhanced synchronous simpleHtmlToMarkdown.");
  console.log("Input HTML length:", html.length);
  console.log("Input HTML sample:", html.substring(0, 500) + '...');

  // 1. Remove contents within script and style tags
  html = html.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '');

  // 2. Replace <br> tags with newline
  html = html.replace(/<br\s*\/?>/gi, "\n");

  // 3. Replace date macros:
  //    Convert <time datetime="2025-04-09" /> to "2025/4/9"
  html = html.replace(/<time[^>]*datetime="([^"]+)"[^>]*\/?>/gi, (match, datetime) => {
    const parts = datetime.split("-");
    if (parts.length === 3) {
      const year = parts[0];
      const month = String(parseInt(parts[1], 10));
      const day = String(parseInt(parts[2], 10));
      return year + "/" + month + "/" + day;
    }
    return datetime;
  });

  // 4. Replace user mention macros with a placeholder format.
  //    Extract the account-id attribute and output as @[account-id:xxx]
  html = html.replace(
    /<ac:link>\s*<ri:user[^>]*ri:account-id=["']([^"']+)["'][^>]*\/>\s*<\/ac:link>/gi,
    (match, accountId) => {
      return "@[account-id:" + accountId + "]";
    }
  );

  // 5. Replace various Confluence macros with appropriate Markdown
  
  // 5a. Replace code block macros with language (process first to avoid conflicts)
  html = html.replace(
    /<ac:structured-macro[^>]*ac:name=["']code["'][^>]*>[\s\S]*?<ac:parameter[^>]*ac:name=["']language["'][^>]*>(.*?)<\/ac:parameter>[\s\S]*?<ac:plain-text-body[^>]*>\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/ac:plain-text-body>[\s\S]*?<\/ac:structured-macro>/gi,
    (match, language, code) => {
      return "\n```" + language.trim() + "\n" + code.trim() + "\n```\n\n";
    }
  );

  // 5b. Replace code snippet macros with Markdown code blocks (without language)
  html = html.replace(
    /<ac:structured-macro[^>]*ac:name=["']code["'][^>]*>[\s\S]*?<ac:plain-text-body[^>]*>\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/ac:plain-text-body>[\s\S]*?<\/ac:structured-macro>/gi,
    (match, code) => {
      return "\n```\n" + code.trim() + "\n```\n\n";
    }
  );

  // 5c. Replace expand macro (collapsible content) - process before generic macros
  html = html.replace(
    /<ac:structured-macro[^>]*ac:name=["']expand["'][^>]*>[\s\S]*?<ac:parameter[^>]*ac:name=["']title["'][^>]*>\s*(.*?)\s*<\/ac:parameter>[\s\S]*?<ac:rich-text-body[^>]*>\s*([\s\S]*?)\s*<\/ac:rich-text-body>[\s\S]*?<\/ac:structured-macro>/gi,
    (match, title, content) => {
      const cleanContent = content.replace(/<[^>]+>/g, '').trim();
      return `\n<details>\n<summary>${title.trim()}</summary>\n\n${cleanContent}\n\n</details>\n\n`;
    }
  );

  // 5d. Replace info/note/warning macros
  html = html.replace(
    /<ac:structured-macro[^>]*ac:name=["'](info|note|warning|tip)["'][^>]*>[\s\S]*?<ac:rich-text-body[^>]*>([\s\S]*?)<\/ac:rich-text-body>[\s\S]*?<\/ac:structured-macro>/gi,
    (match, type, content) => {
      const cleanContent = content.replace(/<[^>]+>/g, '').trim();
      return `\n> **${type.toUpperCase()}**: ${cleanContent}\n\n`;
    }
  );

  // 5e. Replace table of contents macro
  html = html.replace(
    /<ac:structured-macro[^>]*ac:name=["']toc["'][^>]*>[\s\S]*?<\/ac:structured-macro>/gi,
    '<!-- Table of Contents -->\n'
  );

  // 5f. Replace attachment/image macros
  html = html.replace(
    /<ac:image[^>]*>[\s\S]*?<ri:attachment[^>]*ri:filename=["']([^"']+)["'][^>]*\/>[\s\S]*?<\/ac:image>/gi,
    (match, filename) => {
      return `![${filename}](${filename})\n`;
    }
  );

  // 5g. Replace status macro (status labels)
  html = html.replace(
    /<ac:structured-macro[^>]*ac:name=["']status["'][^>]*>[\s\S]*?<ac:parameter[^>]*ac:name=["']title["'][^>]*>(.*?)<\/ac:parameter>[\s\S]*?<\/ac:structured-macro>/gi,
    (match, status) => {
      return `\n**Status: ${status.trim()}**\n\n`;
    }
  );

  // 5h. Replace anchor macro (bookmarks)
  html = html.replace(
    /<ac:structured-macro[^>]*ac:name=["']anchor["'][^>]*>[\s\S]*?<ac:parameter[^>]*ac:name=["'](name|anchor)["'][^>]*>(.*?)<\/ac:parameter>[\s\S]*?<\/ac:structured-macro>/gi,
    (match, paramName, anchorName) => {
      return `<a id="${anchorName.trim()}"></a>\n`;
    }
  );

  // 5i. Replace quote macro
  html = html.replace(
    /<ac:structured-macro[^>]*ac:name=["']quote["'][^>]*>[\s\S]*?<ac:rich-text-body[^>]*>([\s\S]*?)<\/ac:rich-text-body>[\s\S]*?<\/ac:structured-macro>/gi,
    (match, content) => {
      const cleanContent = content.replace(/<[^>]+>/g, '').trim();
      return `> ${cleanContent}\n`;
    }
  );

  // 5j. Replace panel/note macros (different types)
  html = html.replace(
    /<ac:structured-macro[^>]*ac:name=["'](panel|note)["'][^>]*>[\s\S]*?<ac:rich-text-body[^>]*>([\s\S]*?)<\/ac:rich-text-body>[\s\S]*?<\/ac:structured-macro>/gi,
    (match, type, content) => {
      const cleanContent = content.replace(/<[^>]+>/g, '').trim();
      return `> **${type.toUpperCase()}**: ${cleanContent}\n`;
    }
  );

  // 5k. Replace generic structured macros (fallback) - clean up any remaining macro artifacts
  html = html.replace(
    /<ac:structured-macro[^>]*ac:name=["']([^"']+)["'][^>]*>[\s\S]*?<\/ac:structured-macro>/gi,
    (match, macroName) => {
      return `<!-- Macro: ${macroName} -->\n`;
    }
  );

  // 5l. Clean up any remaining Confluence-specific elements
  html = html.replace(/<ac:[^>]*>[\s\S]*?<\/ac:[^>]*>/gi, '');
  html = html.replace(/<ri:[^>]*\/?>/gi, '');
  html = html.replace(/class="[^"]*"/gi, '');
  html = html.replace(/id="[^"]*"/gi, '');
  // Keep data-type attributes for special table processing
  html = html.replace(/data-(?!type=)[^=]*="[^"]*"/gi, '');

  // 6. Convert heading tags (<h1> to <h6>) to Markdown headings
  html = html.replace(/<h1[^>]*>(.*?)<\/h1>/gi, "\n# $1\n\n");
  html = html.replace(/<h2[^>]*>(.*?)<\/h2>/gi, "\n## $1\n\n");
  html = html.replace(/<h3[^>]*>(.*?)<\/h3>/gi, "\n### $1\n\n");
  html = html.replace(/<h4[^>]*>(.*?)<\/h4>/gi, "\n#### $1\n\n");
  html = html.replace(/<h5[^>]*>(.*?)<\/h5>/gi, "\n##### $1\n\n");
  html = html.replace(/<h6[^>]*>(.*?)<\/h6>/gi, "\n###### $1\n\n");

  // 7. Convert blockquote tags to Markdown block quotes
  //    If the blockquote contains <p> tags, process each separately.
  html = html.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (match, content) => {
    const paragraphs = content.match(/<p[^>]*>[\s\S]*?<\/p>/gi);
    if (paragraphs) {
      const lines = paragraphs.map(p => p.replace(/<p[^>]*>(.*?)<\/p>/i, "$1").trim());
      return "\n" + lines.map(line => "> " + line).join("\n") + "\n\n";
    } else {
      let text = content.replace(/<[^>]+>/g, '').trim();
      return "\n" + text.split('\n').map(line => "> " + line.trim()).join("\n") + "\n\n";
    }
  });

  // 8. Convert unordered list (<ul>) items to Markdown list
  html = html.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (match, listContent) => {
    const listItems = listContent.replace(/<li[^>]*>(.*?)<\/li>/gi, (match, liContent) => {
      return "- " + liContent.trim() + "\n";
    });
    return "\n" + listItems + "\n";
  });

  // 9. Convert ordered list (<ol>) items to Markdown numbered list
  html = html.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (match, listContent) => {
    let counter = 1;
    const listItems = listContent.replace(/<li[^>]*>(.*?)<\/li>/gi, (match, liContent) => {
      return counter++ + ". " + liContent.trim() + "\n";
    });
    return "\n" + listItems + "\n";
  });

  // Debug: Check HTML before table processing
  console.log("=== HTML BEFORE TABLE PROCESSING ===");
  const tablesBefore = html.match(/<table[^>]*>[\s\S]*?<\/table>/gi);
  if (tablesBefore) {
    console.log("Found", tablesBefore.length, "tables before processing:");
    tablesBefore.forEach((table, index) => {
      console.log(`Pre-processing Table ${index + 1}:`, table);
    });
  } else {
    console.log("No tables found in HTML before processing");
  }
  console.log("=== END PRE-TABLE DEBUG ===");

  // 10. Convert table tags to Markdown table format
  html = html.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (match, tableContent) => {
    console.log('=== PROCESSING INDIVIDUAL TABLE ===');
    console.log('Full table match:', match);
    console.log('Table content extracted:', tableContent);
    
    // Check if this is a database or schema table (special handling)
    const isDbTable = match.includes('data-type="database-table"') || 
                      match.includes('data-type=\'database-table\'');
    const isSchemaTable = match.includes('data-type="schema-table"') || 
                          match.includes('data-type=\'schema-table\'');
                          
    console.log(`Table type: ${isDbTable ? 'Database' : isSchemaTable ? 'Schema' : 'Normal'} table`);
    
    // Remove any table wrapper elements like thead, tbody, tfoot
    tableContent = tableContent.replace(/<\/?t(head|body|foot)[^>]*>/gi, '');
    
    // Extract all rows
    let rows = tableContent.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi);
    if (!rows || rows.length === 0) {
      console.log('No table rows found');
      return '';
    }
    
    console.log('Found', rows.length, 'table rows');
    
    let mdRows = [];
    let columnCount = 0;
    let isFirstRow = true;
    
    rows.forEach((row, rowIndex) => {
      console.log(`Processing row ${rowIndex}:`, row.substring(0, 200) + '...');
      
      // Clean up the row content first
      let cleanRow = row.replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, '$1');
      
      // Extract all cells (both th and td)
      let allCells = [];
      let cellMatches = cleanRow.match(/<(th|td)[^>]*>[\s\S]*?<\/\1>/gi);
      
      if (cellMatches) {
        cellMatches.forEach(cellMatch => {
          let content = cellMatch.replace(/<(th|td)[^>]*>([\s\S]*?)<\/\1>/i, '$2');
          allCells.push(cleanCellContent(content));
        });
      }
      
      console.log(`Row ${rowIndex}: found ${allCells.length} cells:`, allCells);
      
      if (allCells.length > 0) {
        columnCount = Math.max(columnCount, allCells.length);
        mdRows.push("| " + allCells.join(" | ") + " |");
        
        // Add separator row after the first row
        if (isFirstRow) {
          let separator = allCells.map(() => "---");
          mdRows.push("| " + separator.join(" | ") + " |");
          isFirstRow = false;
        }
      }
    });
    
    console.log('Final table markdown rows:', mdRows.length);
    console.log('Generated markdown table:', mdRows.join('\n'));
    return "\n" + mdRows.join("\n") + "\n\n";
  });
  
  // Helper function to clean cell content
  function cleanCellContent(content) {
    // Remove HTML tags but preserve text content
    content = content.replace(/<br\s*\/?>/gi, ' ');
    content = content.replace(/<p[^>]*>/gi, '');
    content = content.replace(/<\/p>/gi, ' ');
    content = content.replace(/<[^>]+>/g, '');
    // Clean up whitespace and decode entities
    content = content.replace(/\s+/g, ' ').trim();
    // Remove any remaining special characters that might break table format
    content = content.replace(/\|/g, '&#124;');
    return content || ' ';
  }

  // 11.5. Convert pre-formatted code blocks (from JSON content) to Markdown code blocks
  html = html.replace(/<pre[^>]*style="[^"]*background-color:[^"]*"[^>]*>([\s\S]*?)<\/pre>/gi, (match, content) => {
    console.log("Converting pre-formatted block to markdown code block");
    // Clean up the content and preserve formatting
    const cleanContent = content
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .trim();
    
    return `\n\`\`\`json\n${cleanContent}\n\`\`\`\n\n`;
  });

  // 11.8. Convert paragraph tags (<p>) to newline (if not already processed)
  html = html.replace(/<p[^>]*>(.*?)<\/p>/gi, "$1\n\n");

  // 12. Remove any remaining HTML tags (but preserve details/summary for expand macros)
  html = html.replace(/<(?!\/?(?:details|summary)\b)[^>]+>/g, '');

  // 12.5. Clean up formatting but preserve necessary whitespace
  // Only remove excessive whitespace, preserve single newlines
  html = html.replace(/\n{3,}/g, '\n\n'); // More than 2 newlines to double
  html = html.replace(/[ \t]{2,}/g, ' '); // Multiple spaces/tabs to single space
  html = html.replace(/^[ \t]+|[ \t]+$/gm, ''); // Trim spaces/tabs from line edges but keep newlines

  // 13. Replace HTML entities using an extended mapping
  const htmlEntityMap = {
    "&nbsp;": " ",
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": "\"",
    "&#39;": "'",
    "&larr;": "←",
    "&rarr;": "→",
    "&uarr;": "↑",
    "&darr;": "↓"
    // Add more entities if needed.
  };
  function decodeHtmlEntities(str) {
    return str.replace(/&[a-zA-Z0-9#]+;/g, (entity) => {
      return htmlEntityMap[entity] || entity;
    });
  }
  html = decodeHtmlEntities(html);

  return html.trim();
}
