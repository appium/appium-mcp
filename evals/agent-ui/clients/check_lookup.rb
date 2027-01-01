# Parse only. The parent process supplies the pinned call and the proposed call.
require 'json'
require 'prism'

def reject
  print 'mismatch'
  exit 1
end

def parse(source)
  result = Prism.parse(source)
  reject unless result.success? && result.comments.empty? && !result.data_loc
  result.value
end

expected, proposal = JSON.parse(STDIN.read)
actual = parse(proposal)
# Prism distinguishes command syntax from a parenthesized call.
with_parens = expected.sub('find_element ', 'find_element(') + ')'
reject unless [expected, with_parens].any? { |call| parse(call) === actual }
