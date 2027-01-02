# Parse only. Never evaluate a proposal or print parser diagnostics.
require 'json'
require 'prism'

def reject(reason)
  print reason
  exit 1
end

def parse(source)
  result = Prism.parse(source)
  reject('syntax') unless result.success? && result.comments.empty? && !result.data_loc
  result.value
end

expected, proposal = JSON.parse(STDIN.read)
actual = parse(proposal)
trusted = parse(expected)
exit 0 if trusted === actual
reject('lookup') unless expected.start_with?('d.find_element ')

# Prism distinguishes command syntax from a parenthesized call.
parenthesized = parse(expected.sub('find_element ', 'find_element(') + ')')
exit 0 if parenthesized === actual
calls = actual.statements.body
reject('scope') unless calls.one? && calls.first.is_a?(Prism::CallNode)
call = calls.first
original = trusted.statements.body.first
reject('receiver') unless call.receiver === original.receiver && call.name == original.name
args = call.arguments&.arguments
reject('strategy') unless args&.length == 2 && args.first === original.arguments.arguments.first
reject('dynamic') unless args.last.is_a?(Prism::StringNode)
# Replace only the literal and recheck the entire call before comparing XPath.
literal = args.last.location
pinned = original.arguments.arguments.last
normalized = proposal.dup
normalized[literal.start_offset...literal.end_offset] = pinned.location.slice
shape = parse(normalized)
reject('lookup') unless trusted === shape || parenthesized === shape
print JSON.generate([pinned.unescaped, args.last.unescaped])
