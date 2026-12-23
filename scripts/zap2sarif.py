import json
import argparse
import re

def clean_uri(uri):
    if not uri:
        return "unknown-url"
    # Remove scheme (http:// or https://)
    cleaned = re.sub(r'^\w+://', '', uri)
    # Remove the port (e.g. :8080), but keep a `:30` in the path or query
    cleaned = re.sub(r'^([^/?#]*):\d+(?=[/?#]|$)', r'\1', cleaned)
    # Remove the path's trailing slash; one that ends a query belongs to its value
    if '?' not in cleaned and '#' not in cleaned:
        cleaned = cleaned.rstrip('/')
    return cleaned

def ignored_rule_ids(rules_file):
    if not rules_file:
        return set()

    ignored = set()
    with open(rules_file, 'r', encoding='utf-8') as file:
        for line in file:
            columns = line.strip().split('\t')
            if len(columns) >= 2 and not columns[0].startswith('#') and columns[1] == 'IGNORE':
                ignored.add(f"ZAP-{columns[0]}")
    return ignored


def is_server_error(alert):
    """ZAP's response-code script raises 4xx (Informational) and 5xx (Low) under one rule id.

    The rules files ignore that rule, 100000, because fuzzing is expected to be answered with
    4xx. A 5xx is an unhandled failure in the application, so it stays a finding.
    """
    return alert.get('pluginid') == '100000' and alert.get('riskcode', '0') != '0'


def scoped_rule_exclusions(rules_file):
    """Mirror packaged scans' per-rule OUTOFSCOPE regexes, not a global rule ignore."""
    exclusions = {}
    if rules_file:
        with open(rules_file, 'r', encoding='utf-8') as file:
            for line in file:
                columns = line.strip().split('\t', 2)
                if len(columns) == 3 and not columns[0].startswith('#') and columns[1] == 'OUTOFSCOPE':
                    pattern = re.compile(columns[2])
                    for rule in columns[0].split(','):
                        key = '*' if rule == '*' else f'ZAP-{rule}'
                        exclusions.setdefault(key, []).append(pattern)
    return exclusions


def main(file_in, file_out, rules_file=None, target=None):
    try:
        with open(file_in, 'r', encoding='utf-8') as file:
            zap_data = json.load(file)
    except Exception as e:
        raise SystemExit(f"Error loading ZAP report: {e}") from e

    ignored_rules = ignored_rule_ids(rules_file)
    scoped_exclusions = scoped_rule_exclusions(rules_file)

    target_hosts = set()
    if target:
        cleaned_target = re.sub(r'^\w+://', '', target).split(':')[0].split('/')[0].lower()
        if cleaned_target:
            target_hosts.add(cleaned_target)
    if not target_hosts:
        target_hosts.update(["localhost", "127.0.0.1"])

    # Initializing SARIF structure
    sarif = {
        "version": "2.1.0",
        "$schema": "https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0-rtm.5.json",
        "runs": [{
            "tool": {
                "driver": {
                    "name": "OWASP ZAP",
                    "version": zap_data.get("@version", "2.14.0"),
                    "informationUri": "https://www.zaproxy.org/",
                    "rules": []
                }
            },
            "results": []
        }]
    }

    # Dictionary to register unique rules
    rule_ids = {}

    # Processing each alert
    for site in zap_data.get("site", []):
        site_host = site.get("@host", "").lower()
        # Restrict findings to in-scope target application; ignore third-party CDNs or external sites
        if site_host and site_host not in target_hosts:
            continue

        for alert in site.get("alerts", []):
            rule_id = f"ZAP-{alert.get('pluginid', alert.get('alertRef', 'unknown'))}"
            if rule_id in ignored_rules and not is_server_error(alert):
                continue
            patterns = scoped_exclusions.get('*', []) + scoped_exclusions.get(rule_id, [])
            instances = [
                instance for instance in alert.get('instances', [])
                if not any(pattern.match(instance.get('uri', '')) for pattern in patterns)
            ]
            if not instances:
                continue
            
            # Map riskcode to GHA severity level (error, warning, note)
            riskcode = alert.get("riskcode", "0")
            level = "note"
            if riskcode == "3":
                level = "error"
            elif riskcode in ("2", "1"):
                level = "warning"

            cwe_id = alert.get("cweid", "")
            tags = [alert.get("riskdesc", "")]
            if cwe_id and cwe_id != "-1":
                tags.append(f"external/cwe/cwe-{cwe_id}")

            if rule_id not in rule_ids:
                sarif["runs"][0]["tool"]["driver"]["rules"].append({
                    "id": rule_id,
                    "name": alert.get("name", alert.get("alert", "ZAP Alert")),
                    "shortDescription": {"text": alert.get("alert", alert.get("name", "ZAP Alert"))},
                    "fullDescription": {"text": clean_html(alert.get("desc", ""))},
                    "help": {
                        "text": clean_html(alert.get("solution", "")), 
                        "markdown": clean_html(alert.get("solution", ""))
                    },
                    # A property of the rule itself (SARIF 2.1.0 §3.49.14); consumers ignore
                    # one inside the free-form property bag.
                    "defaultConfiguration": {"level": level},
                    "properties": {"tags": tags}
                })
                rule_ids[rule_id] = True

            for instance in instances:
                uri = instance.get("uri", "")
                cleaned_uri = clean_uri(uri)
                
                # Create detailed message matching SvanBoxel design
                message_parts = [
                    f"**{alert.get('name', 'ZAP Alert')}**",
                    f"\n\n**Description:** {clean_html(alert.get('desc', ''))}",
                    f"\n**URI:** {uri}",
                    f"\n**Method:** {instance.get('method', '')}"
                ]
                if instance.get("param"):
                    message_parts.append(f"\n**Parameter:** {instance.get('param')}")
                if instance.get("evidence"):
                    message_parts.append(f"\n**Evidence:** {instance.get('evidence')}")
                if instance.get("otherinfo"):
                    message_parts.append(f"\n**Other Info:** {instance.get('otherinfo')}")
                
                sarif["runs"][0]["results"].append({
                    "ruleId": rule_id,
                    "level": level,
                    "message": {"text": "".join(message_parts)},
                    "locations": [{
                        "physicalLocation": {
                            "artifactLocation": {
                                "uri": cleaned_uri
                            },
                            "region": {
                                "startLine": 1
                            }
                        },
                        "logicalLocations": [{
                            "name": uri,
                            "kind": instance.get("method", "GET")
                        }]
                    }],
                    "properties": {
                        "confidence": alert.get("confidence", ""),
                        "evidence": instance.get("evidence", ""),
                        "parameter": instance.get("param", ""),
                        "method": instance.get("method", "")
                    }
                })

    # Saving SARIF file
    try:
        with open(file_out, 'w', encoding='utf-8') as sarif_file:
            json.dump(sarif, sarif_file, indent=2)
        print(f"SARIF report generated at {file_out}")
    except Exception as e:
        raise SystemExit(f"Error saving SARIF report: {e}") from e

def clean_html(text):
    if not text:
        return ""
    # Strip basic HTML tags
    cleaned = re.sub(r'<p>', '', text)
    cleaned = re.sub(r'</p>', '\n', cleaned)
    cleaned = re.sub(r'<br\s*/?>', '\n', cleaned)
    return cleaned

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Convert ZAP JSON report to SARIF format.")
    parser.add_argument("file_in", help="Input ZAP JSON file")
    parser.add_argument("file_out", help="Output SARIF JSON file")
    parser.add_argument("--rules-file", help="ZAP rules file whose IGNORE and URL-scoped OUTOFSCOPE entries are omitted from SARIF")
    parser.add_argument("--target", help="Target URL or host to restrict reported findings to in-scope targets")
    args = parser.parse_args()
    main(args.file_in, args.file_out, args.rules_file, args.target)
