#!/bin/bash
# Set an issue-level field (Priority, Size) or the issue type on a Snugug/fantasy-world-generator issue.
# Usage: bash set-issue-field.sh <issue-number> Priority <P0|P1|P2|P3>
#        bash set-issue-field.sh <issue-number> Size <XS|S|M|L|XL>
#        bash set-issue-field.sh <issue-number> Type <Task|Bug|Feature|Epic>
set -euo pipefail
declare -A F=([Priority]=IFSS_kgDOAwV-tA [Size]=IFSS_kgDOAwYHAQ)
declare -A O=(
  [Priority:P0]=IFSSO_kgDOBUpywQ [Priority:P1]=IFSSO_kgDOBUpywg [Priority:P2]=IFSSO_kgDOBUpyww [Priority:P3]=IFSSO_kgDOBUpyxA
  [Size:XS]=IFSSO_kgDOBUtieQ [Size:S]=IFSSO_kgDOBUtieA [Size:M]=IFSSO_kgDOBUtidw [Size:L]=IFSSO_kgDOBUtidg [Size:XL]=IFSSO_kgDOBUtidQ)
declare -A T=([Task]=IT_kwDOAAXBZM4COL_8 [Bug]=IT_kwDOAAXBZM4COL_9 [Feature]=IT_kwDOAAXBZM4COL_- [Epic]=IT_kwDOAAXBZM45CkfF)
n=$1 field=$2 value=$3
id=$(gh api repos/Snugug/fantasy-world-generator/issues/$n -q .node_id)
if [[ $field == Type ]]; then
  t=${T[$value]:?unknown type $value}
  gh api graphql -f query='mutation($i:ID!,$t:ID!){ updateIssueIssueType(input:{issueId:$i, issueTypeId:$t}){ issue { issueType { name } } } }' -f i="$id" -f t="$t" -q '.data.updateIssueIssueType.issue.issueType.name'
else
  f=${F[$field]:?unknown field $field}; o=${O[$field:$value]:?unknown value $value for $field}
  gh api graphql -f query='mutation($i:ID!,$f:ID!,$o:ID!){ setIssueFieldValue(input:{issueId:$i, issueFields:[{fieldId:$f, singleSelectOptionId:$o}]}){ clientMutationId } }' -f i="$id" -f f="$f" -f o="$o" >/dev/null
  echo "#$n $field=$value"
fi
