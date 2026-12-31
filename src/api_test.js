// api_test.js - Database API Testing for Chrome Extension
// This module contains API testing functions to discover how to access Confluence database content

console.log("Database API Testing module loaded");

// Export function for use in background.js
export async function runAllDatabaseTests(domain, email, apiToken, pageId) {
  const auth = btoa(`${email}:${apiToken}`);
  const baseUrl = `https://${domain}`;
  const results = [];
  
  console.log(`Starting database API tests for page ${pageId} on ${domain}`);
  
  // Test 1: Standard REST API v2 - Page content
  try {
    const response = await fetch(`${baseUrl}/rest/api/content/${pageId}?expand=body.export_view,children.page`, {
      method: 'GET',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Accept': 'application/json'
      }
    });
    
    const result = {
      name: 'REST API v2 - Page Content',
      success: response.ok,
      status: response.status
    };
    
    if (response.ok) {
      const data = await response.json();
      result.dataSize = JSON.stringify(data).length;
      console.log('REST API v2 page content:', data);
    } else {
      result.error = await response.text();
    }
    results.push(result);
  } catch (error) {
    results.push({
      name: 'REST API v2 - Page Content',
      success: false,
      error: error.message
    });
  }
  
  // Test 2: GraphQL - Real DatabaseUnifiedQuery (from HAR analysis)
  try {
    const query = {
      query: `query DatabaseUnifiedQuery($databaseId: ID!, $pageSize: Int, $cursor: String) {
        contentById(id: $databaseId) {
          ... on Database {
            id
            title
            items(first: $pageSize, after: $cursor) {
              edges {
                node {
                  id
                  properties {
                    id
                    property {
                      id
                      name
                      type
                    }
                    value
                  }
                }
              }
              pageInfo {
                hasNextPage
                endCursor
              }
            }
          }
        }
      }`,
      variables: {
        databaseId: pageId,
        pageSize: 50
      }
    };
    
    const response = await fetch(`${baseUrl}/cgraphql`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(query)
    });
    
    const result = {
      name: 'GraphQL - Real DatabaseUnifiedQuery',
      success: response.ok,
      status: response.status
    };
    
    if (response.ok) {
      const data = await response.json();
      result.dataSize = JSON.stringify(data).length;
      console.log('GraphQL DatabaseUnifiedQuery result:', data);
      console.log('GraphQL DatabaseUnifiedQuery result (detailed):', JSON.stringify(data, null, 2));
      
      // Extract actual database content
      if (data.data && data.data.contentById && data.data.contentById.items) {
        result.databaseItems = data.data.contentById.items.edges?.length || 0;
        result.hasData = result.databaseItems > 0;
        console.log(`Found ${result.databaseItems} database items`);
      } else if (data.data && data.data.database && data.data.database.items) {
        result.databaseItems = data.data.database.items.edges?.length || 0;
        result.hasData = result.databaseItems > 0;
        console.log(`Found ${result.databaseItems} database items`);
      }
    } else {
      result.error = await response.text();
    }
    results.push(result);
  } catch (error) {
    results.push({
      name: 'GraphQL - Real DatabaseUnifiedQuery',
      success: false,
      error: error.message
    });
  }
  
  // Test 2b: Simple GraphQL - contentById
  try {
    const query = {
      query: `query {
        contentById(id: "${pageId}") {
          id
          title
          type
          ... on Database {
            items(first: 10) {
              edges {
                node {
                  id
                }
              }
            }
          }
        }
      }`
    };
    
    const response = await fetch(`${baseUrl}/cgraphql`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(query)
    });
    
    const result = {
      name: 'GraphQL - Simple contentById',
      success: response.ok,
      status: response.status
    };
    
    if (response.ok) {
      const data = await response.json();
      result.dataSize = JSON.stringify(data).length;
      console.log('GraphQL Simple contentById result:', data);
      console.log('GraphQL Simple contentById result (detailed):', JSON.stringify(data, null, 2));
    } else {
      result.error = await response.text();
    }
    results.push(result);
  } catch (error) {
    results.push({
      name: 'GraphQL - Simple contentById',
      success: false,
      error: error.message
    });
  }
  
  // Test 3: Specialized Database Domain
  try {
    const dbDomain = 'nct-databases.prod-east.frontend.public.atl-paas.net';
    const response = await fetch(`https://${dbDomain}/api/database/${pageId}/content`, {
      method: 'GET',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Accept': 'application/json'
      }
    });
    
    const result = {
      name: 'Specialized Database Domain',
      success: response.ok,
      status: response.status
    };
    
    if (response.ok) {
      const data = await response.json();
      result.dataSize = JSON.stringify(data).length;
      console.log('Specialized database domain result:', data);
    } else {
      result.error = await response.text();
    }
    results.push(result);
  } catch (error) {
    results.push({
      name: 'Specialized Database Domain',
      success: false,
      error: error.message
    });
  }
  
  // Test 4: REST API v1 - Legacy page content
  try {
    const response = await fetch(`${baseUrl}/rest/api/content/${pageId}?expand=body.export_view,metadata.properties`, {
      method: 'GET',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Accept': 'application/json'
      }
    });
    
    const result = {
      name: 'REST API v1 - Legacy Content',
      success: response.ok,
      status: response.status
    };
    
    if (response.ok) {
      const data = await response.json();
      result.dataSize = JSON.stringify(data).length;
      console.log('REST API v1 legacy content:', data);
    } else {
      result.error = await response.text();
    }
    results.push(result);
  } catch (error) {
    results.push({
      name: 'REST API v1 - Legacy Content',
      success: false,
      error: error.message
    });
  }
  
  // Test 5: Database-specific endpoint attempt
  try {
    const response = await fetch(`${baseUrl}/rest/api/content/${pageId}/database`, {
      method: 'GET',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Accept': 'application/json'
      }
    });
    
    const result = {
      name: 'Database-specific Endpoint',
      success: response.ok,
      status: response.status
    };
    
    if (response.ok) {
      const data = await response.json();
      result.dataSize = JSON.stringify(data).length;
      console.log('Database-specific endpoint result:', data);
    } else {
      result.error = await response.text();
    }
    results.push(result);
  } catch (error) {
    results.push({
      name: 'Database-specific Endpoint',
      success: false,
      error: error.message
    });
  }
  
  // Test 6: Child pages (databases might be stored as child pages)
  try {
    const response = await fetch(`${baseUrl}/rest/api/content/${pageId}/child/page?expand=body.export_view`, {
      method: 'GET',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Accept': 'application/json'
      }
    });
    
    const result = {
      name: 'Child Pages API',
      success: response.ok,
      status: response.status
    };
    
    if (response.ok) {
      const data = await response.json();
      result.dataSize = JSON.stringify(data).length;
      console.log('Child pages API result:', data);
    } else {
      result.error = await response.text();
    }
    results.push(result);
  } catch (error) {
    results.push({
      name: 'Child Pages API',
      success: false,
      error: error.message
    });
  }
  
  // Test 7: Content properties (metadata might contain database info)
  try {
    const response = await fetch(`${baseUrl}/rest/api/content/${pageId}/property`, {
      method: 'GET',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Accept': 'application/json'
      }
    });
    
    const result = {
      name: 'Content Properties API',
      success: response.ok,
      status: response.status
    };
    
    if (response.ok) {
      const data = await response.json();
      result.dataSize = JSON.stringify(data).length;
      console.log('Content properties API result:', data);
    } else {
      result.error = await response.text();
    }
    results.push(result);
  } catch (error) {
    results.push({
      name: 'Content Properties API',
      success: false,
      error: error.message
    });
  }
  
  console.log('All database API tests completed:', results);
  return results;
}
