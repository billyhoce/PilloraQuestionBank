import { useState } from 'react'
import { api } from '../../api/client'
import Modal from '../Modal'
import SimpleTab from '../../features/reference/tabs/SimpleTab'
import RichTextEditor from './RichTextEditor'
import Spinner from '../Spinner'

const CONFIG_FORM_FIELDS = [
  'subtitle1_placeholder',
  'subtitle2_placeholder',
  'cover_body',
  'header_text',
  'additional_instructions',
  'footer_text',
]

function presetsOf(config) {
  return Object.fromEntries(CONFIG_FORM_FIELDS.map(k => [k, config?.[k] ?? '']))
}

// Admin popup on the Generate page for the generation config: the cover-title
// list users pick from, and the generation presets (subtitle placeholders plus
// the rich-text cover body / header / additional instructions / footer) that
// every non-admin paper prints and every admin paper uses unless overridden.
// Cover titles save on each add/edit/delete; the presets save together, and
// closing with unsaved preset edits asks first. Every save hands the new config
// to `onConfigChange` so the Generate form picks it up. Mount it only while
// open: each opening starts from the saved presets.
export default function GenerationSettingsModal({ onClose, config, onConfigChange }) {
  // Seeded once per opening — a title save updates `config` but keeps the edits.
  const [form, setForm] = useState(() => presetsOf(config))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  const saved = presetsOf(config)
  const dirty = CONFIG_FORM_FIELDS.some(k => form[k] !== saved[k])

  function setField(key, value) {
    setForm(prev => ({ ...prev, [key]: value }))
  }

  function handleClose() {
    if (saving) return // the save closes the popup itself when it lands
    if (dirty && !window.confirm('Discard your unsaved changes to the generation presets?')) return
    onClose()
  }

  async function refreshTitles() {
    const titles = await api.coverTitles.list()
    onConfigChange({ ...config, titles })
  }

  async function handleSave() {
    setSaving(true)
    setError(null)
    try {
      onConfigChange(await api.generationConfig.update(form))
      onClose()
    } catch (e) {
      setError(e?.message || 'Failed to save the generation presets.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal isOpen onClose={handleClose} title="Generation settings" wide>
      <div className="space-y-8">
        <section className="space-y-2">
          <h3 className="text-base font-medium text-gray-900">Cover Titles</h3>
          <p className="text-sm text-gray-500">
            Users generating a paper must pick their cover title from this list (the first entry is
            the default). Admins can also type a custom title.
          </p>
          <SimpleTab
            label="Cover Title"
            rows={config?.titles ?? []}
            loading={false}
            onCreate={async (name) => { await api.coverTitles.create(name); await refreshTitles() }}
            onUpdate={async (id, name) => { await api.coverTitles.update(id, name); await refreshTitles() }}
            onDelete={async (id) => { await api.coverTitles.delete(id); await refreshTitles() }}
          />
        </section>

        <section className="space-y-4">
          <h3 className="text-base font-medium text-gray-900">Generation Presets</h3>
          <p className="text-sm text-gray-500">
            Every paper a user generates prints a cover page with this cover body, plus this header,
            additional instructions and footer; admins use them too unless they untick
            &ldquo;Use preset&rdquo;. The subtitle placeholders are the grey hint text in the
            Generate form&rsquo;s subtitle fields.
          </p>

          <div className="space-y-1">
            <label className="text-sm text-gray-700" htmlFor="subtitle1-placeholder">
              Subtitle 1 placeholder
            </label>
            <input
              id="subtitle1-placeholder"
              type="text"
              value={form.subtitle1_placeholder}
              onChange={e => setField('subtitle1_placeholder', e.target.value)}
              placeholder="e.g. Secondary 3 Mathematics"
              className="w-full px-3 py-2 border border-gray-300 rounded text-sm"
            />
          </div>

          <div className="space-y-1">
            <label className="text-sm text-gray-700" htmlFor="subtitle2-placeholder">
              Subtitle 2 placeholder
            </label>
            <input
              id="subtitle2-placeholder"
              type="text"
              value={form.subtitle2_placeholder}
              onChange={e => setField('subtitle2_placeholder', e.target.value)}
              placeholder="e.g. 2024 Prelim"
              className="w-full px-3 py-2 border border-gray-300 rounded text-sm"
            />
          </div>

          <div className="space-y-1">
            <span className="text-sm text-gray-700">Cover body</span>
            <RichTextEditor
              label="Cover body"
              value={form.cover_body}
              onChange={value => setField('cover_body', value)}
            />
          </div>

          <div className="space-y-1">
            <span className="text-sm text-gray-700">Header</span>
            <p className="text-xs text-gray-500">
              Branding shown right-aligned on the top rule of every page. Each line stacks
              upward so the last line sits on the rule; links print blue and stay clickable.
            </p>
            <RichTextEditor
              label="Header"
              rows={2}
              value={form.header_text}
              onChange={value => setField('header_text', value)}
            />
          </div>

          <div className="space-y-1">
            <span className="text-sm text-gray-700">Additional instructions</span>
            <p className="text-xs text-gray-500">
              Shown below the top rule on the first page of the question paper.
            </p>
            <RichTextEditor
              label="Additional instructions"
              rows={2}
              value={form.additional_instructions}
              onChange={value => setField('additional_instructions', value)}
            />
          </div>

          <div className="space-y-1">
            <span className="text-sm text-gray-700">Footer</span>
            <p className="text-xs text-gray-500">
              Shown at the bottom of every page, left of the page number.
            </p>
            <RichTextEditor
              label="Footer"
              rows={2}
              value={form.footer_text}
              onChange={value => setField('footer_text', value)}
            />
          </div>

          {error ? (
            <div className="text-sm rounded px-3 py-2 bg-amber-50 text-amber-800 border border-amber-200">
              {error}
            </div>
          ) : null}

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={handleClose}
              disabled={saving}
              className="border border-gray-300 rounded px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="px-4 py-2 bg-blue-600 text-white rounded text-sm hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed flex items-center gap-2"
            >
              {saving ? <Spinner size="sm" /> : null}
              {saving ? 'Saving…' : 'Save presets'}
            </button>
          </div>
        </section>
      </div>
    </Modal>
  )
}
