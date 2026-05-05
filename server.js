/**
 * SortIA – Backend Server (Versão 2.0 - Arquitetura Híbrida de IA)
 * Node.js + Express
 * 
 * Responsabilidades:
 *   - Proxy seguro para múltiplos provedores de IA (Anthropic, OpenAI, Google Gemini)
 *   - Roteamento inteligente baseado no nível de análise (Básico, Expert, Premium)
 *   - Integração com Stripe (criação de PaymentIntent / Pix)
 *   - Gerenciamento de créditos
 *   - Sistema de indicações e bônus
 * 
 * Deploy recomendado: Railway.app ou Render.com
 */

import express from 'express'
import cors from 'cors'
import Stripe from 'stripe'
import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import { GoogleGenerativeAI } from '@google/generative-ai'

const app = express()
const PORT = process.env.PORT || 3001

// ── Clientes de serviços ─────────────────────────────────────
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
const gemini = new GoogleGenerativeAI(process.env.GOOGLE_GEMINI_API_KEY)

app.use(cors({ origin: process.env.ALLOWED_ORIGIN || '*' }))
app.use(express.json())

// ── UTILITÁRIOS ──────────────────────────────────────────────

/**
 * Determina qual provedor de IA usar baseado no nível de análise
 * @param {string} nivel - 'basico', 'expert' ou 'premium'
 * @returns {string} - 'gemini', 'openai' ou 'anthropic'
 */
const getProviderForLevel = (nivel) => {
  switch (nivel) {
    case 'premium':
      return 'anthropic' // Claude Sonnet 4 - Máxima qualidade
    case 'expert':
      return 'openai' // GPT-4o - Custo-benefício
    default:
      return 'gemini' // Gemini 2.5 Flash - Mais econômico
  }
}

/**
 * Determina o número máximo de tokens baseado no nível
 * @param {string} nivel - 'basico', 'expert' ou 'premium'
 * @returns {number} - Máximo de tokens
 */
const getMaxTokensForLevel = (nivel) => {
  switch (nivel) {
    case 'premium':
      return 2048
    case 'expert':
      return 1536
    default:
      return 800
  }
}

/**
 * Chama a API do Anthropic Claude
 */
const callAnthropic = async (systemPrompt, userMessage, nivel) => {
  const maxTokens = getMaxTokensForLevel(nivel)
  
  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: maxTokens,
    system: systemPrompt,
    messages: [{ role: 'user', content: userMessage }]
  })
  
  return response.content.map(b => b.text || '').join('').trim()
}

/**
 * Chama a API do OpenAI GPT-4o
 */
const callOpenAI = async (systemPrompt, userMessage, nivel) => {
  const maxTokens = getMaxTokensForLevel(nivel)
  
  const response = await openai.chat.completions.create({
    model: 'gpt-4o',
    max_tokens: maxTokens,
    system: systemPrompt,
    messages: [{ role: 'user', content: userMessage }]
  })
  
  return response.choices[0]?.message?.content || ''
}

/**
 * Chama a API do Google Gemini 2.5 Flash
 */
const callGemini = async (systemPrompt, userMessage, nivel) => {
  const model = gemini.getGenerativeModel({ model: 'gemini-2.5-flash' })
  
  const response = await model.generateContent({
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `${systemPrompt}\n\n${userMessage}`
          }
        ]
      }
    ]
  })
  
  return response.response.text() || ''
}

/**
 * Gera uma dica usando o provedor apropriado
 */
const generateTip = async (systemPrompt, userMessage, nivel) => {
  const provider = getProviderForLevel(nivel)
  
  try {
    switch (provider) {
      case 'anthropic':
        return await callAnthropic(systemPrompt, userMessage, nivel)
      case 'openai':
        return await callOpenAI(systemPrompt, userMessage, nivel)
      case 'gemini':
        return await callGemini(systemPrompt, userMessage, nivel)
      default:
        throw new Error(`Provedor desconhecido: ${provider}`)
    }
  } catch (error) {
    console.error(`Erro ao chamar ${provider}:`, error.message)
    throw error
  }
}

// ── ROTA: Gerar dica via IA ──────────────────────────────────
/**
 * POST /api/dica
 * 
 * Body:
 *   - systemPrompt: string (instruções do sistema)
 *   - userMessage: string (mensagem do usuário)
 *   - nivel: string ('basico', 'expert', 'premium')
 * 
 * Response:
 *   - text: string (dica gerada)
 *   - provider: string (provedor utilizado)
 *   - nivel: string (nível de análise)
 */
app.post('/api/dica', async (req, res) => {
  const { systemPrompt, userMessage, nivel } = req.body

  // Validação básica
  if (!systemPrompt || !userMessage || !nivel) {
    return res.status(400).json({
      error: 'Campos obrigatórios: systemPrompt, userMessage, nivel'
    })
  }

  if (!['basico', 'expert', 'premium'].includes(nivel)) {
    return res.status(400).json({
      error: 'Nível inválido. Use: basico, expert ou premium'
    })
  }

  try {
    const provider = getProviderForLevel(nivel)
    const text = await generateTip(systemPrompt, userMessage, nivel)

    if (!text) {
      return res.status(500).json({ error: 'Resposta vazia da IA' })
    }

    res.json({
      text,
      provider,
      nivel,
      timestamp: new Date().toISOString()
    })
  } catch (err) {
    console.error('Erro ao gerar dica:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// ── ROTA: Criar PaymentIntent (cartão de crédito via Stripe) ─
/**
 * POST /api/pagamento/cartao
 * 
 * Body:
 *   - pacoteId: string ('p1', 'p2', 'p3', 'p4')
 *   - userId: string (ID do usuário)
 * 
 * Response:
 *   - clientSecret: string (para confirmar pagamento no frontend)
 */
app.post('/api/pagamento/cartao', async (req, res) => {
  const { pacoteId, userId } = req.body

  const PACOTES = {
    p1: { creditos: 10, amount: 490, desc: 'SortIA – Pacote Starter (Cr$ 10)' },
    p2: { creditos: 25, amount: 990, desc: 'SortIA – Pacote Padrão (Cr$ 25)' },
    p3: { creditos: 60, amount: 1990, desc: 'SortIA – Pacote Pro (Cr$ 60)' },
    p4: { creditos: 150, amount: 3990, desc: 'SortIA – Pacote Expert (Cr$ 150)' }
  }

  const pacote = PACOTES[pacoteId]
  if (!pacote) return res.status(400).json({ error: 'Pacote inválido' })

  try {
    const paymentIntent = await stripe.paymentIntents.create({
      amount: pacote.amount,
      currency: 'brl',
      description: pacote.desc,
      metadata: { userId, pacoteId, creditos: pacote.creditos },
      payment_method_types: ['card']
    })
    res.json({ clientSecret: paymentIntent.client_secret })
  } catch (err) {
    console.error('Stripe error:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// ── ROTA: Criar PaymentIntent com Pix ───────────────────────
/**
 * POST /api/pagamento/pix
 * 
 * Body:
 *   - pacoteId: string ('p1', 'p2', 'p3', 'p4')
 *   - userId: string (ID do usuário)
 * 
 * Response:
 *   - clientSecret: string
 *   - qrCode: string (URL da imagem do QR code)
 *   - pixCopyPaste: string (chave Pix para copiar e colar)
 *   - expiresAt: string (data/hora de expiração)
 */
app.post('/api/pagamento/pix', async (req, res) => {
  const { pacoteId, userId } = req.body

  const PACOTES = {
    p1: { creditos: 10, amount: 490 },
    p2: { creditos: 25, amount: 990 },
    p3: { creditos: 60, amount: 1990 },
    p4: { creditos: 150, amount: 3990 }
  }

  const pacote = PACOTES[pacoteId]
  if (!pacote) return res.status(400).json({ error: 'Pacote inválido' })

  try {
    const paymentIntent = await stripe.paymentIntents.create({
      amount: pacote.amount,
      currency: 'brl',
      payment_method_types: ['pix'],
      metadata: { userId, pacoteId, creditos: pacote.creditos }
    })

    res.json({
      clientSecret: paymentIntent.client_secret,
      qrCode: paymentIntent.next_action?.pix_display_qr_code?.image_url_png,
      pixCopyPaste: paymentIntent.next_action?.pix_display_qr_code?.data,
      expiresAt: paymentIntent.next_action?.pix_display_qr_code?.expires_at
    })
  } catch (err) {
    console.error('Stripe Pix error:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// ── ROTA: Webhook Stripe (confirmar pagamento) ───────────────
/**
 * POST /api/webhook
 * 
 * Webhook para confirmar pagamentos do Stripe
 * Configure no Stripe Dashboard: Webhooks → Add endpoint → /api/webhook
 * Eventos: payment_intent.succeeded
 */
app.post('/api/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature']
  let event

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    )
  } catch (err) {
    return res.status(400).send(`Webhook Error: ${err.message}`)
  }

  if (event.type === 'payment_intent.succeeded') {
    const pi = event.data.object
    const { userId, pacoteId, creditos } = pi.metadata

    // TODO: Atualizar saldo no banco de dados
    // await db.users.addCredits(userId, Number(creditos))

    // TODO: Processar bônus de indicação (1% recorrente)
    // await processarBonusIndicacao(userId, Number(creditos))

    console.log(
      `✓ Pagamento confirmado: user=${userId} pacote=${pacoteId} creditos=${creditos}`
    )
  }

  res.json({ received: true })
})

// ── ROTA: Saúde do servidor ──────────────────────────────────
/**
 * GET /health
 * 
 * Verifica se o servidor está rodando
 */
app.get('/health', (_, res) => {
  res.json({
    status: 'ok',
    app: 'SortIA',
    version: '2.0',
    providers: {
      anthropic: !!process.env.ANTHROPIC_API_KEY,
      openai: !!process.env.OPENAI_API_KEY,
      gemini: !!process.env.GOOGLE_GEMINI_API_KEY
    }
  })
})

// ── ROTA: Informações de provedores ──────────────────────────
/**
 * GET /api/providers
 * 
 * Retorna informações sobre os provedores de IA configurados
 */
app.get('/api/providers', (_, res) => {
  res.json({
    providers: {
      basico: {
        provider: 'gemini',
        model: 'Gemini 2.5 Flash',
        maxTokens: 800,
        costPerMillion: 0.30
      },
      expert: {
        provider: 'openai',
        model: 'GPT-4o',
        maxTokens: 1536,
        costPerMillion: 2.50
      },
      premium: {
        provider: 'anthropic',
        model: 'Claude Sonnet 4',
        maxTokens: 2048,
        costPerMillion: 3.00
      }
    }
  })
})

// ── Iniciar servidor ─────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n╔════════════════════════════════════════════════════╗`)
  console.log(`║  SortIA Backend v2.0 (Arquitetura Híbrida de IA)  ║`)
  console.log(`║  Rodando na porta ${PORT}                           ║`)
  console.log(`╚════════════════════════════════════════════════════╝\n`)

  // Verificar provedores configurados
  const providers = []
  if (process.env.ANTHROPIC_API_KEY) providers.push('✓ Anthropic Claude')
  if (process.env.OPENAI_API_KEY) providers.push('✓ OpenAI GPT-4o')
  if (process.env.GOOGLE_GEMINI_API_KEY) providers.push('✓ Google Gemini')

  if (providers.length === 0) {
    console.warn('⚠️  Nenhum provedor de IA configurado!')
    console.warn('Configure as chaves de API no arquivo .env\n')
  } else {
    console.log('Provedores de IA configurados:')
    providers.forEach(p => console.log(`  ${p}`))
    console.log()
  }
})
