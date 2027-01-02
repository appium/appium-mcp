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

# A failure message may describe the value already read. Do not allow a
# second lookup or an arbitrary method call in string interpolation.
def diagnostic?(node, local)
  return true if node.is_a?(Prism::StringNode)
  return false unless local && node.is_a?(Prism::InterpolatedStringNode)

  node.parts.all? do |part|
    next true if part.is_a?(Prism::StringNode)
    next false unless part.is_a?(Prism::EmbeddedStatementsNode)

    reads = part.statements&.body
    next false unless reads&.one?

    value = reads.first
    # The full tree check below binds local to the verified String read.
    if value.is_a?(Prism::CallNode)
      next false unless value.name == :inspect && !value.arguments && !value.block

      value = value.receiver
    end
    value.is_a?(Prism::LocalVariableReadNode) && value.name == local
  end
end

# Generate only the trusted positional and keyword XPath forms. Require
# a complete tree match even when the result is assigned to a local.
if expected.include?('raise unless')
  steps = actual.statements.body
  guard = steps.last
  reject('scope') unless guard.is_a?(Prism::UnlessNode)
  local = steps[1].name if steps[1].is_a?(Prism::LocalVariableWriteNode)
  reject('scope') if local && (!local.match?(/\A[a-z_]\w*\z/) || %i[driver raise].include?(local))
  failure = guard.statements&.body&.first
  if failure.is_a?(Prism::CallNode) && failure.name == :raise && failure.arguments
    args = failure.arguments.arguments
    reject('dynamic') unless args.one? && diagnostic?(args.first, local)
    message = args.first.location
    proposal[message.start_offset...message.end_offset] = "''"
    actual = parse(proposal)
    expected = expected.sub('raise unless', "raise '' unless")
  end
  click, check = expected.lines.map { |line| [line, line.sub('xpath: ', ':xpath, ')] }
  click.product(check).each do |action, assertion|
    prefix, read = assertion.split('unless ')
    read = read.delete_suffix(" == '5'")
    if local
      action = "#{action}#{local} = #{read}\n"
      read = local.to_s
    end
    ["#{read} == '5'", "'5' == #{read}"].each do |comparison|
      exit 0 if parse("#{action}#{prefix}unless #{comparison}") === actual
    end
  end
  reject('lookup')
end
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
