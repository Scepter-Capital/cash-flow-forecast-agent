# Cash Flow Forecast Agent

**A free, open-source 13-week cash flow forecast that builds itself from your books.**

Connect QuickBooks, NetSuite or Sage Intacct, add Stripe, or upload exports from any accounting system. The forecast fills itself in: bank balances, customer invoices, supplier bills, payroll, rent, card and loan payments, and sales tax. Your only job is to say when you plan to pay your bills.

Then ask the questions founders lose sleep over:

- **Will we run out of cash, and when?**
- **Can I make payroll in week 6?**
- **What if our biggest customer pays 30 days late?**
- **Which bills can I push without dropping below my minimum cash?**

**It runs on your own computer. Your financial data never leaves it.**

Built by [Scepter Capital](https://www.sceptercapital.net), M&A advisory for software and technology companies.

![Dashboard with the sample company](docs/dashboard.png)

---

## What it does

### A forecast that builds itself
- **Money in:** open customer invoices, expected 30 days after the invoice date (or when you say), plus new sales estimated from your recent deposits.
- **Money out:** open supplier bills on their due dates, plus payroll, rent, software and other regular payments found in your bank history.
- **Everything else:** credit cards, loans and credit lines, sales tax, payment processors (Stripe, PayPal, Shopify and others) with their payout delays, and accounts in more than one currency.

### An automatic plan you can override
Overdue invoices are spread across the 13 weeks. If cash would dip below the minimum you want to keep, the plan pays some bills later, never more than 30 days past due (you can change the limit) and never for suppliers you mark "pay on time". You choose which bills go first: largest, smallest or least overdue. Drag any card on the Timing board to another week and the plan works around it.

![Timing board](docs/timing-board.png)

### Checks in plain English
Accounts going below zero, weeks under your minimum, cards and credit lines over their limits, overdue bills, invoices with no expected date, missing exchange rates and payments waiting for your OK, each with what to do about it.

### Email alerts
A daily check on your computer emails you (and anyone you add) when a week is about to drop below your minimum. It uses your own email account; nothing goes through Scepter.

### Excel export
One click gives you a workbook with live formulas: the 13-week forecast, every item behind it, open invoices, open bills and accounts. Change an item in Excel and the totals and cash balances update. Negatives show in parentheses.

### Your brand
Add your company logo and brand colors in Setup, Branding, and the app carries them: your logo in the top bar, your colors on the buttons, tabs and charts. Upload a logo and the colors are picked from it; change any of them with a color picker or a hex code. If a color would be hard to read, the charts use a darker shade, and money in and money out always stay easy to tell apart. The agent offers to do this for you once, and the branding stays on your computer.

---

## Get your data in

| Source | How |
|---|---|
| **QuickBooks Online** | Click Connect, sign in with Intuit. Read-only. |
| **Xero** | Click Connect, sign in with Xero and pick your organisation. Read-only. |
| **NetSuite** (beta) | Your NetSuite admin creates a read-only access token once. The app walks them through it. |
| **Sage Intacct** (beta) | Uses your company's own Sage Web Services licence (sender ID) and a read-only Web Services user. The app walks your admin through it. |
| **Stripe** | Paste a restricted, read-only key. Adds the balance waiting in Stripe and its payout timing. |
| **Any other system** | Upload your AR aging, AP aging and bank transactions as CSV, Excel or OFX/QFX. Reads the standard export layouts of QuickBooks, Xero, NetSuite and Sage Intacct, and most bank downloads. |
| **Just looking** | Open the sample company. |

Connecting an accounting system asks for your name, company and email once (free). Uploading files and the sample need nothing.

---

## Install

### Run the app

Requires [Node.js](https://nodejs.org) 18 or later. No other dependencies.

```
npx -y github:Scepter-Capital/cash-flow-forecast-agent
```

The app opens in your browser at http://127.0.0.1:4813.

### Ask questions in Claude Code

```
/plugin marketplace add Scepter-Capital/cash-flow-forecast-agent
/plugin install cash-flow-forecast@scepter-capital
```

The Scepter Capital catalogue also has the [Software Exit Agent](https://github.com/Scepter-Capital/software-exit-agent): `/plugin install software-exit-agent@scepter-capital`.

Then just ask: *"Build my cash flow forecast"* or *"Can I make payroll in week 6?"*

### Claude Desktop, Cursor and other MCP clients

Add this to your MCP configuration:

```json
{
  "mcpServers": {
    "cash-flow-forecast": {
      "command": "npx",
      "args": ["-y", "-p", "github:Scepter-Capital/cash-flow-forecast-agent", "cash-flow-forecast-mcp"]
    }
  }
}
```

### From source

```
git clone https://github.com/Scepter-Capital/cash-flow-forecast-agent.git
cd cash-flow-forecast-agent
node bin/cff.js
```

---

## Agent tools

| Tool | What it does |
|---|---|
| `start_app` | Opens the app in your browser, starting it if needed |
| `forecast_summary` | Cash today, lowest point, weeks below your minimum, runway |
| `week_detail` | Everything going in and out in a given week |
| `what_if` | Tries changes without saving: move a bill, a customer paying late, a new hire, sales up or down |
| `explain_checks` | Each problem in plain English, with the fix |
| `choose_delay_order` | Saves your choice of which bills get delayed first |
| `refresh_data` | Pulls today's numbers from QuickBooks, NetSuite, Sage Intacct and Stripe |
| `brand_app` | Adds your logo and brand colors to the app, or reports the current branding |
| `export_excel` | Saves the Excel workbook |

---

## Privacy

- **Your financial data stays on your computer**, in `~/.cash-flow-forecast`. Keys and sign-in tokens are stored there too and never shown in the browser.
- **Connections are read-only.** Nothing is ever changed in QuickBooks, NetSuite, Sage Intacct or Stripe.
- **Network calls go only to** the systems you connect, a free public exchange-rate service (European Central Bank rates), your own email server for alerts, and Scepter's connection service for the QuickBooks sign-in.
- **The connection service** exists so you don't need your own Intuit developer account. It completes the sign-in and passes the tokens back to your computer. It stores nothing and never sees your financial data, which goes straight from QuickBooks to you. Its code is in [`broker/`](broker).
- **Registration** sends your name, company and email to Scepter Capital, once. See the [privacy policy](https://www.sceptercapital.net/privacy-policy) and [terms of use](https://www.sceptercapital.net/terms).
- **No telemetry, no analytics.**
- **Delete everything** from Setup, or run `npx -y github:Scepter-Capital/cash-flow-forecast-agent reset`.

---

## FAQ

**Who is it for?** Founders, operators and finance leads at companies that want a weekly view of cash without building a spreadsheet. It works for any industry; the sample is a software company.

**Do I need to know finance?** No. Every line is filled in for you and explained in plain words.

**Can I use my own Intuit or Xero developer keys?** Yes. Put `QBO_CLIENT_ID` and `QBO_CLIENT_SECRET` (or `XERO_CLIENT_ID` and `XERO_CLIENT_SECRET`) in a `.env` file next to `package.json` and the app signs in directly, without the connection service. For Xero, add `http://localhost:4813/connect/xero/callback` as a redirect URI on your Xero app.

**Is Xero supported?** Yes. Connect directly, or upload your Xero exports (aged receivables, aged payables, bank transactions).

**Is this accounting or lending advice?** No. It is a planning tool built on the data and timing you provide.

**Planning an acquisition or a sale?** [Scepter Capital](https://www.sceptercapital.net) advises founders of companies with $5M+ annual revenue on selling, acquiring and preparing for either. info@sceptercapital.net

---

## Contributing

Issues and pull requests are welcome, especially file formats from more accounting systems and banks. Run `npm test` before submitting.

## License

[MIT](LICENSE). Copyright 2026 Scepter Capital Partners Limited.

*Educational tool. Not accounting, lending, investment or tax advice. Forecasts depend on the data and timing you provide.*
