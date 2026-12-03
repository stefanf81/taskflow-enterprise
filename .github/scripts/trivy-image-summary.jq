# Markdown for the job summary of security.yml's published-image scan: every CVE in one
# Trivy JSON report (`trivy image --format json`), one row per CVE, fixable ones first.
# Usage: jq -r --arg image <name> -f trivy-image-summary.jq <report.json>

def rank: {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3}[.] // 4;
# A Markdown table cell: no pipes or line breaks.
def cell: tostring | gsub("[|\r\n]"; " ");

. as $report
| [.Results[]? | .Vulnerabilities[]?]
| group_by(.VulnerabilityID)
| map({
    severity: .[0].Severity,
    id: .[0].VulnerabilityID,
    url: (.[0].PrimaryURL // ""),
    packages: (map(.PkgName) | unique | join(", ")),
    installed: (map(.InstalledVersion) | unique | join(", ")),
    fixed: (map(.FixedVersion // "" | select(. != "")) | unique | join(", ")),
    title: (.[0].Title // "")
  })
| sort_by((.fixed == ""), (.severity | rank), .id)
| . as $cves
| (["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"]
    | map(. as $s | ($cves | map(select(.severity == $s)) | length) as $n
        | select($n > 0) | "\($n) \($s | ascii_downcase)")
    | join(", ")) as $counts
| ($cves | map(select(.fixed != "")) | length) as $fixable
| "### \($image)",
  "",
  "`\($report.Metadata.RepoDigests[0]? // $report.ArtifactName)`",
  "",
  (if ($cves | length) == 0
   then "No known CVEs."
   else
     "**\($cves | length) CVEs** (\($counts)); **\($fixable)** have a fix.",
     "",
     "| Severity | CVE | Packages | Installed | Fixed in | Title |",
     "| --- | --- | --- | --- | --- | --- |",
     ($cves[]
       | "| \(.severity) | \(if .url != "" then "[\(.id)](\(.url))" else .id end) "
         + "| \(.packages | cell) | \(.installed | cell) "
         + "| \(if .fixed != "" then .fixed | cell else "—" end) | \(.title | cell) |")
   end),
  ""
