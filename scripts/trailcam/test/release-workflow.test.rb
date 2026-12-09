require 'json'
require 'open3'
require 'yaml'

root = File.expand_path('../../..', __dir__)
workflow = YAML.safe_load_file(File.join(root, '.github/workflows/trailcam-release.yml'))
job = workflow.fetch('jobs').fetch('publish')
steps = job.fetch('steps')
count = 0
check = lambda do |name, condition|
  abort "FAIL: #{name}" unless condition
  count += 1
  puts "ok #{count} - #{name}"
end

check.call('only a published GitHub release triggers the workflow', workflow.fetch('on') == {
  'release' => { 'types' => ['published'] }
})
check.call('read-only default and only publish job can request an OIDC token',
  workflow.fetch('permissions') == { 'contents' => 'read' } &&
  workflow.fetch('jobs').keys == ['publish'] &&
  job.fetch('permissions') == { 'contents' => 'read', 'id-token' => 'write' })
check.call('only approved GitHub actions are used, pinned to full SHAs', steps.filter_map { |step| step['uses'] } == [
  'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09',
  'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce'
])
check.call('checkout discards credentials; public npm uses provenance without a secret',
  steps[0].fetch('with').fetch('persist-credentials') == false &&
  steps[1].fetch('with').fetch('registry-url') == 'https://registry.npmjs.org' &&
  steps.last.fetch('working-directory') == 'dist/trailcam' &&
  steps.last.fetch('run') == 'npm publish --provenance --access public' &&
  !workflow.to_s.match?(/\b(?:secrets\.|NPM_TOKEN\b|NODE_AUTH_TOKEN\b)/))

tag_step = steps.find { |step| step['name'] == 'Check release tag' }
stage_step = steps.find { |step| step['run'] == 'bash scripts/trailcam/build-check.sh bun scripts/trailcam/pack.ts' }
check.call('tag verification and the verified build precede publish',
  tag_step && stage_step && steps.index(tag_step) < steps.index(stage_step) && stage_step != steps.last)
version = JSON.parse(File.read(File.join(root, 'trailcam.version.json'))).fetch('version')
_, accepted = Open3.capture2e({ 'GITHUB_REF_NAME' => "v#{version}" }, 'bash', '-euc', tag_step.fetch('run'), chdir: root)
error, rejected = Open3.capture2e({ 'GITHUB_REF_NAME' => 'unrelated-tag' }, 'bash', '-euc', tag_step.fetch('run'), chdir: root)
check.call('tag guard accepts the Trailcam version and rejects a mismatched tag',
  accepted.success? && !rejected.success? && error.include?("Release tag must be v#{version}"))
puts "#{count} offline release checks passed"
