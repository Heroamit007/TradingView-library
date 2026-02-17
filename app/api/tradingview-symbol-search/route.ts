import { NextResponse } from "next/server";

const TV_SYMBOL_SEARCH = "https://symbol-search.tradingview.com/symbol_search/";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get("symbol") || "").trim().toUpperCase();

  if (!symbol) {
    return NextResponse.json({ error: "Missing symbol query parameter." }, { status: 400 });
  }

  const queryText = symbol.includes(":") ? symbol.split(":")[1] : symbol;
  const endpoint = `${TV_SYMBOL_SEARCH}?text=${encodeURIComponent(queryText)}&hl=1&exchange=&lang=en&type=&domain=production`;

  try {
    const response = await fetch(endpoint, {
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0",
      },
      cache: "no-store",
    });

    const bodyText = await response.text();

    if (!response.ok) {
      return NextResponse.json(
        {
          error: "TradingView request failed",
          status: response.status,
          endpoint,
          body: bodyText.slice(0, 500),
        },
        { status: response.status }
      );
    }

    let json: unknown;
    try {
      json = JSON.parse(bodyText);
    } catch {
      return NextResponse.json(
        {
          error: "TradingView response was not valid JSON",
          endpoint,
          body: bodyText.slice(0, 500),
        },
        { status: 502 }
      );
    }

    return NextResponse.json({ symbol, endpoint, data: json }, { status: 200 });
  } catch (error) {
    return NextResponse.json(
      {
        error: "Proxy request failed",
        message: error instanceof Error ? error.message : "Unknown error",
        endpoint,
      },
      { status: 500 }
    );
  }
}
