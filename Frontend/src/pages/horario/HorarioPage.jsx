import { useEffect, useMemo, useState } from "react"
import {
    AlertCircle,
    CalendarDays,
    CheckCircle2,
    Clock3,
    Loader2,
    Plus,
    Save,
    TrendingUp,
    UserRound,
    X
} from "lucide-react"
import "../admin/admin.css"
import {
    getApiError,
    getAssiduidade,
    getFuncionarios,
    registrarDiaAssiduidade
} from "../../services/api.js"
import { useAuthStore } from "../../store/authStore.js"
import { horaParaMinutos } from "../../utils/validacoes.js"
import "../admin/admin.css"
import "./horario.css"

const HORAS_PREVISTAS_DIA = 10 * 60
// Deve acompanhar FATOR_HORAS_EXTRAS em Backend/src/services/salario.js.
const FATOR_HORAS_EXTRAS = 1
const HORARIO_BASE = { entrada: "09:00", saida: "19:00" }
const DIAS_CURTOS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"]
const TIPOS_FALTA = new Set(["falta_justificada", "falta_injustificada", "ausencia"])
// O backend tambem nao conta horas de um dia marcado como sem registo.
const TIPOS_SEM_HORAS = new Set([...TIPOS_FALTA, "sem_registo"])
const MINUTOS_INICIO_ATRASO = 9 * 60

function pad2(valor) {
    return String(valor).padStart(2, "0")
}

function dataAtual() {
    const agora = new Date()
    return `${agora.getFullYear()}-${pad2(agora.getMonth() + 1)}-${pad2(agora.getDate())}`
}

function periodoAtual() {
    return dataAtual().slice(0, 7)
}

function normalizarData(valor) {
    return String(valor || "").slice(0, 10)
}

function limitesDoMes(periodo) {
    const [ano, mes] = periodo.split("-").map(Number)
    const totalDias = new Date(ano, mes, 0).getDate()
    return {
        de: `${periodo}-01`,
        ate: `${periodo}-${pad2(totalDias)}`,
        diasNoMes: totalDias
    }
}

function adicionarDiasData(dataIso, quantidade) {
    const [ano, mes, dia] = dataIso.split("-").map(Number)
    return new Date(Date.UTC(ano, mes - 1, dia + quantidade)).toISOString().slice(0, 10)
}

function diferencaEmDias(de, ate) {
    const [anoDe, mesDe, diaDe] = de.split("-").map(Number)
    const [anoAte, mesAte, diaAte] = ate.split("-").map(Number)
    return Math.round(
        (Date.UTC(anoAte, mesAte - 1, diaAte) - Date.UTC(anoDe, mesDe - 1, diaDe)) / 86400000
    )
}

// Mesmo corte do backend: dias anteriores contam sempre; o dia de hoje so
// entra depois de fechado (saida registada ou falta marcada). Meses passados
// contam o mes inteiro e meses futuros ainda nao tem horas previstas.
function corteDoPeriodo(periodo) {
    const { de, ate, diasNoMes } = limitesDoMes(periodo)
    const hoje = dataAtual()
    const ontem = adicionarDiasData(hoje, -1)
    const limite = ontem < de ? null : (ontem > ate ? ate : ontem)

    return {
        de,
        ate,
        diasNoMes,
        hoje,
        ontem,
        diasAteOntem: limite ? diferencaEmDias(de, limite) + 1 : 0,
        hojeNoPeriodo: hoje >= de && hoje <= ate
    }
}

function formatarMoeda(valor) {
    return `${Number(valor || 0).toLocaleString("pt-MZ")} MT`
}

function criarDiasDoMes(periodo) {
    const [ano, mes] = periodo.split("-").map(Number)
    if (!ano || !mes) return []

    const totalDias = new Date(ano, mes, 0).getDate()
    const hoje = dataAtual()

    return Array.from({ length: totalDias }, (_, indice) => {
        const dia = indice + 1
        const data = `${ano}-${pad2(mes)}-${pad2(dia)}`
        const objetoData = new Date(ano, mes - 1, dia)
        const diaSemana = objetoData.getDay()

        return {
            dia,
            data,
            diaSemana,
            fimSemana: diaSemana === 0 || diaSemana === 6,
            hoje: data === hoje
        }
    })
}

function nomeDoMes(periodo) {
    const [ano, mes] = periodo.split("-").map(Number)
    if (!ano || !mes) return periodo

    const texto = new Intl.DateTimeFormat("pt-PT", {
        month: "long",
        year: "numeric"
    }).format(new Date(ano, mes - 1, 1))

    return texto.charAt(0).toUpperCase() + texto.slice(1)
}

function formatarHora(valor) {
    return String(valor || "").slice(0, 5)
}

function formatarDuracao(minutos) {
    if (minutos === null || minutos === undefined) return "—"

    const total = Math.max(0, Math.round(Number(minutos) || 0))
    const horas = Math.floor(total / 60)
    const restantes = total % 60

    return `${horas}h ${pad2(restantes)}m`
}

function ausenciasDoRegisto(registo) {
    if (!Array.isArray(registo?.ausencias)) return []

    return registo.ausencias
        .map((ausencia) => ({
            ...ausencia,
            hora_inicio: formatarHora(ausencia?.hora_inicio),
            hora_fim: formatarHora(ausencia?.hora_fim),
            motivo: ausencia?.motivo || null
        }))
        .filter((ausencia) => ausencia.hora_inicio && ausencia.hora_fim)
}

function minutosDeAusencias(ausencias) {
    return ausencias.reduce((total, ausencia) => {
        const inicio = horaParaMinutos(ausencia.hora_inicio)
        const fim = horaParaMinutos(ausencia.hora_fim)

        return inicio !== null && fim !== null && fim > inicio
            ? total + (fim - inicio)
            : total
    }, 0)
}

function calcularHorasDia(registo) {
    const entrada = formatarHora(registo?.hora_entrada_real)
    const saida = formatarHora(registo?.hora_saida_real)
    const entradaMin = entrada ? horaParaMinutos(entrada) : null
    const saidaMin = saida ? horaParaMinutos(saida) : null
    const tipo = registo?.tipo_ocorrencia
    const falta = TIPOS_FALTA.has(tipo)
    const semHoras = TIPOS_SEM_HORAS.has(tipo)
    const completo = entradaMin !== null && saidaMin !== null
    const invalido = completo && saidaMin <= entradaMin
    const fechado = falta || (tipo !== "sem_registo" && completo && !invalido)
    const ausencias = semHoras ? [] : ausenciasDoRegisto(registo)
    const ausenciasMin = minutosDeAusencias(ausencias)

    const minutosBase = completo && !invalido ? saidaMin - entradaMin : 0
    const trabalhadas = !semHoras && completo && !invalido
        ? Math.max(0, minutosBase - ausenciasMin)
        : 0
    const previstas = semHoras || (completo && !invalido) ? HORAS_PREVISTAS_DIA : 0
    const deficeDia = previstas > 0
        ? Math.max(0, HORAS_PREVISTAS_DIA - trabalhadas)
        : 0

    return {
        entrada,
        saida,
        entradaMin,
        saidaMin,
        falta,
        semHoras,
        fechado,
        completo,
        invalido,
        ausencias,
        ausenciasMin,
        trabalhadas,
        deficeDia,
        previstas
    }
}

function validarHorasDoDia(entrada, saida) {
    const entradaMin = entrada ? horaParaMinutos(entrada) : null
    const saidaMin = saida ? horaParaMinutos(saida) : null

    if (entrada && entradaMin === null) {
        return "Hora de entrada inválida."
    }

    if (saida && saidaMin === null) {
        return "Hora de saída inválida."
    }

    if (entradaMin !== null && saidaMin !== null && saidaMin <= entradaMin) {
        return "A hora de saída deve ser posterior à hora de entrada."
    }

    return null
}

function validarAusenciasDoDia(entrada, saida, tipoOcorrencia, ausencias) {
    if (!ausencias || ausencias.length === 0) return null

    if (TIPOS_FALTA.has(tipoOcorrencia)) {
        return "Uma falta de dia inteiro não pode ter ausências parciais."
    }

    const entradaMin = entrada ? horaParaMinutos(entrada) : null
    const saidaMin = saida ? horaParaMinutos(saida) : null

    if (entradaMin === null || saidaMin === null) {
        return "Registe a entrada e a saída antes de marcar ausências."
    }
    if (saidaMin <= entradaMin) {
        return "A hora de saída deve ser posterior à hora de entrada."
    }

    const ordenadas = [...ausencias].sort(
        (a, b) => (horaParaMinutos(a.hora_inicio) ?? 0) - (horaParaMinutos(b.hora_inicio) ?? 0)
    )

    for (let indice = 0; indice < ordenadas.length; indice += 1) {
        const inicio = horaParaMinutos(ordenadas[indice].hora_inicio)
        const fim = horaParaMinutos(ordenadas[indice].hora_fim)

        if (inicio === null || fim === null || fim <= inicio) {
            return `Ausência ${indice + 1}: intervalo inválido.`
        }
        if (inicio < entradaMin || fim > saidaMin) {
            return `Ausência ${indice + 1}: tem de estar dentro do horário de trabalho.`
        }
        if (indice > 0) {
            const anteriorFim = horaParaMinutos(ordenadas[indice - 1].hora_fim)

            if (anteriorFim !== null && inicio < anteriorFim) {
                return "As ausências parciais não podem sobrepor-se."
            }
        }
    }

    return null
}

function resumirRegistos(registos, { periodo, salarioBase = 0 } = {}) {
    const corte = corteDoPeriodo(periodo)
    const salario = Number(salarioBase) || 0
    let trabalhadas = 0
    let dias = 0
    let faltas = 0
    let atrasos = 0
    let ocorrencias = 0
    let ausencias = 0
    let ausenciasDias = 0
    let ausenciasMin = 0
    let fechouHoje = false

    for (const registo of registos) {
        const data = normalizarData(registo?.data)
        if (!data || data < corte.de || data > corte.ate) continue

        const entradaMin = horaParaMinutos(formatarHora(registo?.hora_entrada_real))
        const falta = TIPOS_FALTA.has(registo?.tipo_ocorrencia)
        const atraso = registo?.tipo_ocorrencia === "atraso"
            || (entradaMin !== null && entradaMin > MINUTOS_INICIO_ATRASO)
        const calculo = calcularHorasDia(registo)
        const fechado = calculo.fechado

        if (falta) faltas += 1
        if (atraso) atrasos += 1
        if (registo?.tipo_ocorrencia || atraso || calculo.ausencias.length > 0) ocorrencias += 1

        if (calculo.ausencias.length > 0) {
            ausencias += calculo.ausencias.length
            ausenciasDias += 1
            ausenciasMin += calculo.ausenciasMin
        }

        if (data === corte.hoje && fechado) fechouHoje = true
        const contaHoras = data < corte.hoje || (data === corte.hoje && fechado)
        if (!contaHoras) continue

        trabalhadas += calculo.trabalhadas
        if (calculo.completo && !calculo.invalido && !calculo.semHoras) dias += 1
    }

    const diasConsiderados = corte.diasAteOntem + (corte.hojeNoPeriodo && fechouHoje ? 1 : 0)
    const previstas = diasConsiderados * HORAS_PREVISTAS_DIA
    // O saldo e acumulado ate ao corte: horas acima da meta compensam as horas
    // em falta, tal como no processamento salarial.
    const horasEmFaltaMin = Math.max(0, previstas - trabalhadas)
    const horasExtrasMin = Math.max(0, trabalhadas - previstas)
    const minutosMes = corte.diasNoMes * HORAS_PREVISTAS_DIA
    const valorDeducao = minutosMes > 0
        ? Math.round(salario * horasEmFaltaMin / minutosMes)
        : 0
    const valorHorasExtras = minutosMes > 0
        ? Math.round((salario * horasExtrasMin / minutosMes) * FATOR_HORAS_EXTRAS)
        : 0

    return {
        trabalhadas,
        deficeTotal: horasEmFaltaMin,
        previstas,
        diasConsiderados,
        dataReferencia: corte.hoje,
        incluiHoje: corte.hojeNoPeriodo && fechouHoje,
        horasEmFalta: horasEmFaltaMin,
        horasExtras: horasExtrasMin,
        valorDeducao,
        valorHorasExtras,
        dias,
        faltas,
        atrasos,
        ocorrencias,
        ausencias,
        ausenciasDias,
        ausenciasMin,
        efetividade: previstas > 0 ? (trabalhadas / previstas) * 100 : 0
    }
}

function iniciaisDoNome(nome) {
    return String(nome || "")
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((parte) => parte.charAt(0))
        .join("")
        .toUpperCase()
}

function HorarioPage() {
    const { user } = useAuthStore()
    const podeGerir = user?.permissoes?.includes("assiduidade:gerir")

    const [funcionarios, setFuncionarios] = useState([])
    const [funcionarioId, setFuncionarioId] = useState("")
    const [periodo, setPeriodo] = useState(periodoAtual())
    const [registosMes, setRegistosMes] = useState([])
    const [carregandoFuncionarios, setCarregandoFuncionarios] = useState(true)
    const [carregandoRegistos, setCarregandoRegistos] = useState(true)
    const [erro, setErro] = useState(null)
    const [sucesso, setSucesso] = useState(null)
    const [alterados, setAlterados] = useState(() => new Set())
    const [estados, setEstados] = useState({})
    const [errosDia, setErrosDia] = useState({})
    const [salvando, setSalvando] = useState(false)
    const [versao, setVersao] = useState(0)
    const [ausenciaEmEdicao, setAusenciaEmEdicao] = useState(null)
    const [rascunhoAusencia, setRascunhoAusencia] = useState({
        inicio: "",
        fim: "",
        motivo: ""
    })
    const [erroAusencia, setErroAusencia] = useState(null)

    useEffect(() => {
        let activo = true

        async function carregarFuncionarios() {
            setCarregandoFuncionarios(true)

            try {
                const resposta = await getFuncionarios()
                if (!activo) return

                const lista = Array.isArray(resposta.data) ? resposta.data : []
                setFuncionarios(lista)

                if (lista.length > 0) {
                    const inicial = lista.find((item) => item.estado === "Ativo") || lista[0]
                    setFuncionarioId((actual) => actual || String(inicial.id))
                }
            } catch (error) {
                if (activo) setErro(getApiError(error))
            } finally {
                if (activo) setCarregandoFuncionarios(false)
            }
        }

        carregarFuncionarios()
        return () => { activo = false }
    }, [])

    useEffect(() => {
        let activo = true

        if (!podeGerir) {
            return undefined
        }

        async function carregarRegistos() {
            const { de, ate } = limitesDoMes(periodo)
            setCarregandoRegistos(true)
            setErro(null)

            try {
                const resposta = await getAssiduidade({ de, ate })
                if (!activo) return

                setRegistosMes(Array.isArray(resposta.data) ? resposta.data : [])
                setAlterados(new Set())
                setEstados({})
                setErrosDia({})
                setAusenciaEmEdicao(null)
                setRascunhoAusencia({ inicio: "", fim: "", motivo: "" })
                setErroAusencia(null)
            } catch (error) {
                if (!activo) return
                setRegistosMes([])
                setErro(getApiError(error))
            } finally {
                if (activo) setCarregandoRegistos(false)
            }
        }

        carregarRegistos()
        return () => { activo = false }
    }, [periodo, versao, podeGerir])

    useEffect(() => {
        if (alterados.size === 0) return undefined

        function avisarSaida(event) {
            event.preventDefault()
            event.returnValue = ""
        }

        window.addEventListener("beforeunload", avisarSaida)
        return () => window.removeEventListener("beforeunload", avisarSaida)
    }, [alterados.size])

    const dias = useMemo(() => criarDiasDoMes(periodo), [periodo])

    const registosPorData = useMemo(() => {
        const mapa = new Map()

        for (const registo of registosMes) {
            if (String(registo.funcionario_id) === String(funcionarioId)) {
                mapa.set(normalizarData(registo.data), registo)
            }
        }

        return mapa
    }, [registosMes, funcionarioId])

    const linhas = useMemo(() => {
        const hoje = dataAtual()

        return dias.map((dia) => {
            const registo = registosPorData.get(dia.data) || null
            const calculo = calcularHorasDia(registo)

            // Um dia anterior que não ficou fechado (sem marcação, incompleto
            // ou inválido) conta como 10h em falta até ao corte.
            if (dia.data < hoje && calculo.previstas === 0) {
                return {
                    ...dia,
                    registo,
                    ...calculo,
                    semRegisto: !registo,
                    previstas: HORAS_PREVISTAS_DIA,
                    deficeDia: HORAS_PREVISTAS_DIA
                }
            }

            return { ...dia, registo, ...calculo }
        })
    }, [dias, registosPorData])

    const resumo = useMemo(() => {
        const funcionario = funcionarios.find(
            (item) => String(item.id) === String(funcionarioId)
        )
        return resumirRegistos(
            Array.from(registosPorData.values()),
            { periodo, salarioBase: funcionario?.salario }
        )
    }, [registosPorData, periodo, funcionarios, funcionarioId])

    const resumosEquipa = useMemo(() => {
        const porFuncionario = new Map()

        for (const funcionario of funcionarios) {
            porFuncionario.set(String(funcionario.id), [])
        }

        for (const registo of registosMes) {
            const chave = String(registo.funcionario_id)
            if (!porFuncionario.has(chave)) porFuncionario.set(chave, [])
            porFuncionario.get(chave).push(registo)
        }

        return funcionarios.map((funcionario) => ({
            ...funcionario,
            resumo: resumirRegistos(
                porFuncionario.get(String(funcionario.id)) || [],
                { periodo, salarioBase: funcionario.salario }
            )
        }))
    }, [funcionarios, registosMes, periodo])

    const funcionarioSelecionado = funcionarios.find(
        (item) => String(item.id) === String(funcionarioId)
    )

    function confirmarDescarte() {
        if (alterados.size === 0) return true
        return window.confirm("Existem alterações por guardar. Se continuar, serão perdidas.")
    }

    function limparEstadoTemporario() {
        setAlterados(new Set())
        setEstados({})
        setErrosDia({})
        setAusenciaEmEdicao(null)
        setRascunhoAusencia({ inicio: "", fim: "", motivo: "" })
        setErroAusencia(null)
    }

    function mudarPeriodo(event) {
        const novoPeriodo = event.target.value
        if (!novoPeriodo || novoPeriodo === periodo) return
        if (!confirmarDescarte()) {
            event.target.value = periodo
            return
        }

        limparEstadoTemporario()
        setSucesso(null)
        setErro(null)
        setPeriodo(novoPeriodo)
    }

    function selecionarFuncionario(novoId) {
        if (salvando) return false
        if (!novoId || String(novoId) === String(funcionarioId)) return true
        if (!confirmarDescarte()) return false

        const tinhaAlteracoes = alterados.size > 0
        limparEstadoTemporario()
        setFuncionarioId(String(novoId))
        setSucesso(null)
        setErro(null)

        if (tinhaAlteracoes) {
            setVersao((valor) => valor + 1)
        }

        return true
    }

    function mudarFuncionario(event) {
        const novoId = event.target.value
        const aplicado = selecionarFuncionario(novoId)

        if (!aplicado || !novoId) {
            event.target.value = funcionarioId
        }
    }

    function alterarHora(data, campo, valor) {
        if (!podeGerir || salvando || !funcionarioId) return

        const campoApi = campo === "entrada" ? "hora_entrada_real" : "hora_saida_real"

        setRegistosMes((anterior) => {
            const indice = anterior.findIndex((registo) => (
                String(registo.funcionario_id) === String(funcionarioId)
                && normalizarData(registo.data) === data
            ))

            if (indice >= 0) {
                const copia = [...anterior]
                copia[indice] = {
                    ...copia[indice],
                    [campoApi]: valor || null,
                    tipo_ocorrencia: TIPOS_FALTA.has(copia[indice].tipo_ocorrencia)
                        ? null
                        : copia[indice].tipo_ocorrencia
                }
                return copia
            }

            return [
                ...anterior,
                {
                    id: null,
                    funcionario_id: Number(funcionarioId),
                    data,
                    hora_entrada_real: null,
                    hora_saida_real: null,
                    tipo_ocorrencia: null,
                    [campoApi]: valor || null
                }
            ]
        })

        setAlterados((anterior) => {
            const novo = new Set(anterior)
            novo.add(data)
            return novo
        })
        setEstados((anterior) => ({ ...anterior, [data]: "pendente" }))
        setErrosDia((anterior) => {
            const novo = { ...anterior }
            delete novo[data]
            return novo
        })
        setSucesso(null)
        setErro(null)
    }

    function alternarFalta(data) {
        if (!podeGerir || salvando || !funcionarioId) return

        const registoAtual = registosPorData.get(data)
        const marcada = TIPOS_FALTA.has(registoAtual?.tipo_ocorrencia)
        const tipoOcorrencia = marcada ? null : "falta_injustificada"

        setRegistosMes((anterior) => {
            const indice = anterior.findIndex((registo) => (
                String(registo.funcionario_id) === String(funcionarioId)
                && normalizarData(registo.data) === data
            ))

            if (indice >= 0) {
                const copia = [...anterior]
                copia[indice] = {
                    ...copia[indice],
                    tipo_ocorrencia: tipoOcorrencia,
                    ausencias: tipoOcorrencia ? [] : (copia[indice].ausencias || [])
                }
                return copia
            }

            return [
                ...anterior,
                {
                    id: null,
                    funcionario_id: Number(funcionarioId),
                    data,
                    hora_entrada_real: null,
                    hora_saida_real: null,
                    tipo_ocorrencia: tipoOcorrencia,
                    ausencias: []
                }
            ]
        })

        if (ausenciaEmEdicao === data) {
            setAusenciaEmEdicao(null)
            setErroAusencia(null)
        }

        setAlterados((anterior) => new Set(anterior).add(data))
        setEstados((anterior) => ({ ...anterior, [data]: "pendente" }))
        setErrosDia((anterior) => {
            const novo = { ...anterior }
            delete novo[data]
            return novo
        })
        setSucesso(null)
        setErro(null)
    }

    function marcarDiaAlterado(data) {
        setAlterados((anterior) => new Set(anterior).add(data))
        setEstados((anterior) => ({ ...anterior, [data]: "pendente" }))
        setErrosDia((anterior) => {
            const novo = { ...anterior }
            delete novo[data]
            return novo
        })
        setSucesso(null)
        setErro(null)
    }

    function atualizarAusenciasDia(data, transformar) {
        setRegistosMes((anterior) => {
            const indice = anterior.findIndex((registo) => (
                String(registo.funcionario_id) === String(funcionarioId)
                && normalizarData(registo.data) === data
            ))
            const registoAtual = indice >= 0 ? anterior[indice] : null
            const novas = transformar(ausenciasDoRegisto(registoAtual))
            const registoBase = registoAtual || {
                id: null,
                funcionario_id: Number(funcionarioId),
                data,
                hora_entrada_real: null,
                hora_saida_real: null,
                tipo_ocorrencia: null
            }
            const atualizado = { ...registoBase, ausencias: novas }

            if (indice >= 0) {
                const copia = [...anterior]
                copia[indice] = atualizado
                return copia
            }

            return [...anterior, atualizado]
        })

        marcarDiaAlterado(data)
    }

    function abrirFormularioAusencia(data) {
        if (!podeGerir || salvando) return

        if (ausenciaEmEdicao === data) {
            setAusenciaEmEdicao(null)
            setErroAusencia(null)
            return
        }

        setAusenciaEmEdicao(data)
        setRascunhoAusencia({ inicio: "", fim: "", motivo: "" })
        setErroAusencia(null)
    }

    function adicionarAusencia(data) {
        if (!podeGerir || salvando || !funcionarioId) return

        const registo = registosPorData.get(data) || null
        const calculo = calcularHorasDia(registo)
        const inicio = rascunhoAusencia.inicio
        const fim = rascunhoAusencia.fim

        if (!inicio || !fim) {
            setErroAusencia("Indique a hora de início e de fim da ausência.")
            return
        }

        const nova = {
            hora_inicio: inicio,
            hora_fim: fim,
            motivo: rascunhoAusencia.motivo.trim() || null
        }
        const ausencias = [...calculo.ausencias, nova].sort(
            (a, b) => (horaParaMinutos(a.hora_inicio) ?? 0) - (horaParaMinutos(b.hora_inicio) ?? 0)
        )
        const erro = validarAusenciasDoDia(
            calculo.entrada,
            calculo.saida,
            registo?.tipo_ocorrencia,
            ausencias
        )

        if (erro) {
            setErroAusencia(erro)
            return
        }

        atualizarAusenciasDia(data, () => ausencias)
        setAusenciaEmEdicao(null)
        setRascunhoAusencia({ inicio: "", fim: "", motivo: "" })
        setErroAusencia(null)
    }

    function removerAusencia(data, indice) {
        if (!podeGerir || salvando || !funcionarioId) return

        atualizarAusenciasDia(
            data,
            (ausencias) => ausencias.filter((_, posicao) => posicao !== indice)
        )
        setErroAusencia(null)
    }

    async function guardarAlteracoes() {
        if (!podeGerir || salvando || carregandoRegistos || !funcionarioId || alterados.size === 0) {
            return
        }

        const datas = Array.from(alterados).sort()
        const novosAlterados = new Set(alterados)
        const novosEstados = { ...estados }
        const novosErros = { ...errosDia }
        const registosGuardados = []
        let guardados = 0
        let falhas = 0

        setSalvando(true)
        setErro(null)
        setSucesso(null)

        try {
            for (const data of datas) {
                const registo = registosMes.find((item) => (
                    String(item.funcionario_id) === String(funcionarioId)
                    && normalizarData(item.data) === data
                ))
                const entrada = formatarHora(registo?.hora_entrada_real) || null
                const saida = formatarHora(registo?.hora_saida_real) || null
                const tipoOcorrencia = registo?.tipo_ocorrencia ?? null
                const ausencias = tipoOcorrencia && TIPOS_FALTA.has(tipoOcorrencia)
                    ? []
                    : ausenciasDoRegisto(registo)
                const erroHoras = validarHorasDoDia(entrada, saida)
                const erroAusencias = validarAusenciasDoDia(
                    entrada,
                    saida,
                    tipoOcorrencia,
                    ausencias
                )

                if (erroHoras || erroAusencias) {
                    novosEstados[data] = "erro"
                    novosErros[data] = erroHoras || erroAusencias
                    falhas += 1
                    continue
                }

                if (!registo?.id && !entrada && !saida && !tipoOcorrencia && ausencias.length === 0) {
                    novosAlterados.delete(data)
                    delete novosEstados[data]
                    delete novosErros[data]
                    continue
                }

                try {
                    const resposta = await registrarDiaAssiduidade({
                        funcionario_id: Number(funcionarioId),
                        data,
                        hora_entrada_real: entrada,
                        hora_saida_real: saida,
                        tipo_ocorrencia: tipoOcorrencia,
                        ausencias: ausencias.map(({ hora_inicio, hora_fim, motivo }) => ({
                            hora_inicio,
                            hora_fim,
                            motivo
                        }))
                    })

                    registosGuardados.push(resposta.data)
                    novosAlterados.delete(data)
                    novosEstados[data] = "guardado"
                    delete novosErros[data]
                    guardados += 1
                } catch (error) {
                    novosEstados[data] = "erro"
                    novosErros[data] = getApiError(error)
                    falhas += 1
                }
            }

            if (registosGuardados.length > 0) {
                setRegistosMes((anterior) => {
                    const copia = [...anterior]

                    for (const registo of registosGuardados) {
                        const indice = copia.findIndex((item) => (
                            String(item.funcionario_id) === String(registo.funcionario_id)
                            && normalizarData(item.data) === normalizarData(registo.data)
                        ))

                        if (indice >= 0) {
                            copia[indice] = registo
                        } else {
                            copia.push(registo)
                        }
                    }

                    return copia
                })
            }

            setAlterados(novosAlterados)
            setEstados(novosEstados)
            setErrosDia(novosErros)

            if (falhas === 0) {
                setSucesso(
                    guardados > 0
                        ? `${guardados} ${guardados === 1 ? "dia guardado" : "dias guardados"} com sucesso.`
                        : "Não havia alterações para guardar."
                )
            } else {
                setErro(
                    `${guardados} ${guardados === 1 ? "dia guardado" : "dias guardados"}; `
                    + `${falhas} ${falhas === 1 ? "dia com erro" : "dias com erro"}. Corrija os dias assinalados.`
                )
            }
        } finally {
            setSalvando(false)
        }
    }

    function estadoDaLinha(linha) {
        if (errosDia[linha.data]) {
            return { tipo: "erro", texto: "Erro", titulo: errosDia[linha.data] }
        }

        if (linha.falta) {
            return {
                tipo: "aviso",
                texto: "Falta",
                titulo: "Falta marcada: conta como 10 horas em falta."
            }
        }

        if (linha.semRegisto || linha.registo?.tipo_ocorrencia === "sem_registo") {
            return {
                tipo: "aviso",
                texto: "Sem registo",
                titulo: "Sem marcação válida: num dia anterior conta como 10 horas em falta até ao corte."
            }
        }

        if (linha.invalido) {
            return {
                tipo: "erro",
                texto: "Hora inválida",
                titulo: "A hora de saída deve ser posterior à hora de entrada."
            }
        }

        if (linha.ausencias.length > 0) {
            return {
                tipo: "ausencia",
                texto: "Ausência",
                titulo: `${formatarDuracao(linha.ausenciasMin)} de ausência parcial.`
            }
        }

        if (linha.registo?.tipo_ocorrencia === "atraso"
            || (linha.entradaMin !== null && linha.entradaMin > MINUTOS_INICIO_ATRASO)) {
            const minutosAtraso = linha.entradaMin === null
                ? null
                : linha.entradaMin - MINUTOS_INICIO_ATRASO
            return {
                tipo: "aviso",
                texto: "Atraso",
                titulo: minutosAtraso === null
                    ? "Ocorrência de atraso registada."
                    : `Entrada ${formatarDuracao(minutosAtraso)} depois das 09:00.`
            }
        }

        if ((linha.entrada && !linha.saida) || (!linha.entrada && linha.saida)) {
            return {
                tipo: "aviso",
                texto: "Incompleto",
                titulo: "Falta a entrada ou a saída; este dia não conta para as horas previstas."
            }
        }

        if (estados[linha.data] === "pendente") {
            return { tipo: "pendente", texto: "Por guardar" }
        }

        if (estados[linha.data] === "guardado") {
            return { tipo: "guardado", texto: "Guardado" }
        }

        return null
    }

    function abrirFuncionarioPeloTeclado(event, id) {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault()
            selecionarFuncionario(id)
        }
    }

    const totalPorGuardar = alterados.size

    return (
        <div className="app-page">
                <header className="admin-page-header">
                    <div className="admin-page-header-inner">
                        <div>
                            <h1 className="admin-page-title">Controlo mensal de horários</h1>
                            <p className="admin-page-subtitle">
                                Registe a entrada e a saída de cada funcionário. Base diária: {HORARIO_BASE.entrada}–{HORARIO_BASE.saida} (10 horas). As ausências parciais descontam horas e salário.
                            </p>
                        </div>

                        <div className="admin-page-actions">
                            {totalPorGuardar > 0 && (
                                <span className="horario-dirty-count">
                                    {totalPorGuardar} {totalPorGuardar === 1 ? "dia por guardar" : "dias por guardar"}
                                </span>
                            )}
                            <button
                                type="button"
                                className="admin-btn primary"
                                onClick={guardarAlteracoes}
                                disabled={!podeGerir || salvando || carregandoRegistos || totalPorGuardar === 0}
                            >
                                {salvando ? <Loader2 size={18} className="horario-spin" /> : <Save size={18} />}
                                {salvando ? "A guardar..." : "Guardar alterações"}
                            </button>
                        </div>
                    </div>
                </header>

                {erro && <div className="admin-alert error" role="alert">{erro}</div>}
                {sucesso && <div className="admin-alert success" role="status">{sucesso}</div>}

                <section className="horario-toolbar-card">
                    <div className="horario-toolbar-fields">
                        <div className="horario-selector-field">
                            <label htmlFor="horario-mes">
                                <CalendarDays size={15} />
                                Mês
                            </label>
                            <input
                                id="horario-mes"
                                type="mouth"
                                value={periodo}
                                onChange={mudarPeriodo}
                                disabled={salvando}
                            />
                        </div>

                        <div className="horario-selector-field">
                            <label htmlFor="horario-funcionario">
                                <UserRound size={15} />
                                Funcionário
                            </label>
                            <select
                                id="horario-funcionario"
                                value={funcionarioId}
                                onChange={mudarFuncionario}
                                disabled={carregandoFuncionarios || salvando || funcionarios.length === 0}
                            >
                                <option value="">
                                    {carregandoFuncionarios ? "A carregar funcionários..." : "Selecione um funcionário"}
                                </option>
                                {funcionarios.map((funcionario) => (
                                    <option key={funcionario.id} value={funcionario.id}>
                                        {funcionario.nome}{funcionario.estado !== "Ativo" ? " (inativo)" : ""}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="horario-base-chip">
                        <Clock3 size={19} />
                        <div>
                            <strong>Base diária</strong>
                            <span>{HORARIO_BASE.entrada}–{HORARIO_BASE.saida} · 10h por dia</span>
                        </div>
                    </div>
                </section>

                {!carregandoFuncionarios && funcionarios.length === 0 && (
                    <div className="admin-alert info">
                        Ainda não existem funcionários registados. Crie um funcionário antes de registar horários.
                    </div>
                )}

                <section className="horario-stats-grid" aria-label="Resumo mensal">
                    <article className="horario-stat-card">
                        <span className="horario-stat-icon success"><CheckCircle2 size={20} /></span>
                        <div>
                            <span className="horario-stat-label">Horas trabalhadas</span>
                            <strong>{formatarDuracao(resumo.trabalhadas)}</strong>
                            <small>{resumo.dias} {resumo.dias === 1 ? "dia completo" : "dias completos"}</small>
                        </div>
                    </article>

                    <article className="horario-stat-card">
                        <span className="horario-stat-icon warning"><AlertCircle size={20} /></span>
                        <div>
                            <span className="horario-stat-label">Horas em falta até agora</span>
                            <strong>{formatarDuracao(resumo.horasEmFalta)}</strong>
                            <small>
                                {resumo.diasConsiderados} {resumo.diasConsiderados === 1 ? "dia considerado" : "dias considerados"}
                                {" · "}
                                {resumo.valorDeducao > 0 ? `-${formatarMoeda(resumo.valorDeducao)}` : formatarMoeda(0)}
                            </small>
                        </div>
                    </article>

                    <article className="horario-stat-card">
                        <span className="horario-stat-icon primary"><Clock3 size={20} /></span>
                        <div>
                            <span className="horario-stat-label">Horas previstas</span>
                            <strong>{resumo.previstas > 0 ? formatarDuracao(resumo.previstas) : "—"}</strong>
                            <small>10h × {resumo.diasConsiderados} {resumo.diasConsiderados === 1 ? "dia" : "dias"} até ao corte</small>
                        </div>
                    </article>

                    <article className="horario-stat-card">
                        <span className="horario-stat-icon accent"><TrendingUp size={20} /></span>
                        <div>
                            <span className="horario-stat-label">Horas extras até agora</span>
                            <strong>{formatarDuracao(resumo.horasExtras)}</strong>
                            <small>
                                {resumo.valorHorasExtras > 0 ? `+${formatarMoeda(resumo.valorHorasExtras)}` : formatarMoeda(0)}
                                {" · pagas no processamento"}
                            </small>
                        </div>
                    </article>

                    <article className="horario-stat-card">
                        <span className="horario-stat-icon warning"><Clock3 size={20} /></span>
                        <div>
                            <span className="horario-stat-label">Ausências parciais</span>
                            <strong>{resumo.ausenciasMin > 0 ? formatarDuracao(resumo.ausenciasMin) : "—"}</strong>
                            <small>
                                {resumo.ausenciasDias > 0
                                    ? `${resumo.ausenciasDias} ${resumo.ausenciasDias === 1 ? "dia" : "dias"} · ${resumo.ausencias} ${resumo.ausencias === 1 ? "intervalo" : "intervalos"}`
                                    : "Sem ausências no mês"}
                            </small>
                        </div>
                    </article>

                    <article className="horario-stat-card">
                        <span className="horario-stat-icon accent"><TrendingUp size={20} /></span>
                        <div>
                            <span className="horario-stat-label">Efetividade</span>
                            <strong>{resumo.previstas > 0 ? `${resumo.efetividade.toFixed(1)}%` : "—"}</strong>
                            <small>
                                {resumo.incluiHoje ? "Inclui hoje (dia fechado)" : "Até ontem"}
                                {" · trabalhadas / previstas"}
                            </small>
                        </div>
                    </article>
                </section>

                <section className="horario-panel">
                    <header className="horario-panel-header">
                        <div>
                            <h2>{nomeDoMes(periodo)}</h2>
                            <p>
                                {funcionarioSelecionado
                                    ? `Registo diário de ${funcionarioSelecionado.nome}`
                                    : "Selecione um funcionário para registar as horas."}
                            </p>
                        </div>

                        <div className="horario-panel-meta">
                            <span className="admin-badge primary">
                                {resumo.dias} {resumo.dias === 1 ? "dia completo" : "dias completos"}
                            </span>
                            {totalPorGuardar > 0 && (
                                <span className="admin-badge warning">{totalPorGuardar} por guardar</span>
                            )}
                        </div>
                    </header>

                    {carregandoRegistos ? (
                        <div className="horario-loading" role="status">
                            <Loader2 size={22} className="horario-spin" />
                            A carregar registos do mês...
                        </div>
                    ) : !funcionarioId ? (
                        <div className="admin-empty">
                            Selecione um funcionário para consultar ou registar o horário mensal.
                        </div>
                    ) : (
                        <>
                            <div className="horario-table-wrap">
                                <table className="horario-table">
                                    <thead>
                                        <tr>
                                            <th>Dia</th>
                                            <th>Entrada</th>
                                            <th>Saída</th>
                                            <th className="horario-ausencias-header">Ausências parciais</th>
                                            <th>Horas trabalhadas</th>
                                            <th>Horas em falta</th>
                                            <th>Horas previstas</th>
                                            <th>Estado</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {linhas.map((linha) => {
                                            const estado = estadoDaLinha(linha)

                                            return (
                                                <tr
                                                    key={linha.data}
                                                    className={[
                                                        linha.fimSemana ? "fim-semana" : "",
                                                        linha.hoje ? "dia-hoje" : ""
                                                    ].filter(Boolean).join(" ")}
                                                >
                                                    <td>
                                                        <div className="horario-dia">
                                                            <strong>{pad2(linha.dia)}</strong>
                                                            <span>{DIAS_CURTOS[linha.diaSemana]}</span>
                                                        </div>
                                                    </td>
                                                    <td>
                                                        <input
                                                            type="time"
                                                            className="horario-time-input"
                                                            value={linha.entrada}
                                                            onChange={(event) => alterarHora(linha.data, "entrada", event.target.value)}
                                                            disabled={!podeGerir || salvando}
                                                            aria-label={`Hora de entrada do dia ${linha.dia}`}
                                                        />
                                                    </td>
                                                    <td>
                                                        <input
                                                            type="time"
                                                            className="horario-time-input"
                                                            value={linha.saida}
                                                            onChange={(event) => alterarHora(linha.data, "saida", event.target.value)}
                                                            disabled={!podeGerir || salvando}
                                                            aria-label={`Hora de saída do dia ${linha.dia}`}
                                                        />
                                                    </td>
                                                    <td className="horario-ausencias-cell">
                                                        {linha.ausencias.length > 0 && (
                                                            <div className="horario-ausencias-list">
                                                                {linha.ausencias.map((ausencia, indice) => (
                                                                    <span
                                                                        key={ausencia.id ?? `${ausencia.hora_inicio}-${ausencia.hora_fim}-${indice}`}
                                                                        className="horario-ausencia-chip"
                                                                    >
                                                                        <Clock3 size={11} />
                                                                        {ausencia.hora_inicio}–{ausencia.hora_fim}
                                                                        {ausencia.motivo && (
                                                                            <em
                                                                                className="horario-ausencia-motivo"
                                                                                title={ausencia.motivo}
                                                                            >
                                                                                {ausencia.motivo}
                                                                            </em>
                                                                        )}
                                                                        <button
                                                                            type="button"
                                                                            className="horario-ausencia-remove"
                                                                            onClick={() => removerAusencia(linha.data, indice)}
                                                                            disabled={!podeGerir || salvando}
                                                                            aria-label={`Remover ausência das ${ausencia.hora_inicio} às ${ausencia.hora_fim} no dia ${linha.dia}`}
                                                                        >
                                                                            <X size={11} />
                                                                        </button>
                                                                    </span>
                                                                ))}
                                                            </div>
                                                        )}

                                                        {linha.falta ? (
                                                            <span className="horario-ausencia-empty">Dia de falta</span>
                                                        ) : ausenciaEmEdicao === linha.data ? (
                                                            <form
                                                                className="horario-ausencia-form"
                                                                onSubmit={(event) => {
                                                                    event.preventDefault()
                                                                    adicionarAusencia(linha.data)
                                                                }}
                                                            >
                                                                <input
                                                                    type="time"
                                                                    value={rascunhoAusencia.inicio}
                                                                    onChange={(event) => setRascunhoAusencia((anterior) => ({
                                                                        ...anterior,
                                                                        inicio: event.target.value
                                                                    }))}
                                                                    disabled={!podeGerir || salvando}
                                                                    aria-label={`Início da ausência do dia ${linha.dia}`}
                                                                />
                                                                <span className="horario-ausencia-separator">–</span>
                                                                <input
                                                                    type="time"
                                                                    value={rascunhoAusencia.fim}
                                                                    onChange={(event) => setRascunhoAusencia((anterior) => ({
                                                                        ...anterior,
                                                                        fim: event.target.value
                                                                    }))}
                                                                    disabled={!podeGerir || salvando}
                                                                    aria-label={`Fim da ausência do dia ${linha.dia}`}
                                                                />
                                                                <input
                                                                    type="text"
                                                                    className="horario-ausencia-motivo-input"
                                                                    value={rascunhoAusencia.motivo}
                                                                    onChange={(event) => setRascunhoAusencia((anterior) => ({
                                                                        ...anterior,
                                                                        motivo: event.target.value
                                                                    }))}
                                                                    placeholder="Motivo (opcional)"
                                                                    maxLength={255}
                                                                    disabled={!podeGerir || salvando}
                                                                    aria-label={`Motivo da ausência do dia ${linha.dia}`}
                                                                />
                                                                <span className="horario-ausencia-actions">
                                                                    <button
                                                                        type="submit"
                                                                        className="horario-ausencia-add"
                                                                        disabled={!podeGerir || salvando}
                                                                    >
                                                                        <Plus size={13} />
                                                                        Adicionar
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        className="horario-ausencia-cancel"
                                                                        onClick={() => {
                                                                            setAusenciaEmEdicao(null)
                                                                            setErroAusencia(null)
                                                                        }}
                                                                        disabled={salvando}
                                                                        aria-label="Cancelar ausência"
                                                                    >
                                                                        <X size={13} />
                                                                    </button>
                                                                </span>
                                                                {erroAusencia && (
                                                                    <span className="horario-ausencia-erro">{erroAusencia}</span>
                                                                )}
                                                            </form>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                className="horario-ausencia-button"
                                                                onClick={() => abrirFormularioAusencia(linha.data)}
                                                                disabled={!podeGerir || salvando || !linha.entrada || !linha.saida}
                                                                title={!linha.entrada || !linha.saida
                                                                    ? "Registe a entrada e a saída antes de marcar ausências."
                                                                    : undefined}
                                                            >
                                                                <Plus size={13} />
                                                                Adicionar ausência
                                                            </button>
                                                        )}
                                                    </td>
                                                    <td className="horario-value">
                                                        {linha.previstas > 0 ? formatarDuracao(linha.trabalhadas) : "—"}
                                                    </td>
                                                    <td className="horario-value">
                                                        {linha.previstas > 0 ? formatarDuracao(linha.deficeDia) : "—"}
                                                    </td>
                                                    <td className="horario-value">
                                                        {linha.previstas > 0 ? formatarDuracao(linha.previstas) : "—"}
                                                    </td>
                                                    <td>
                                                        {estado ? (
                                                            <span
                                                                className={`horario-status ${estado.tipo}`}
                                                                title={estado.titulo || undefined}
                                                            >
                                                                {estado.texto}
                                                            </span>
                                                        ) : (
                                                            <span className="horario-status-empty">—</span>
                                                        )}
                                                        <button
                                                            type="button"
                                                            className="horario-falta-button"
                                                            onClick={() => alternarFalta(linha.data)}
                                                            disabled={!podeGerir || salvando}
                                                            aria-pressed={linha.falta}
                                                        >
                                                            {linha.falta ? "Remover falta" : "Marcar falta"}
                                                        </button>
                                                    </td>
                                                </tr>
                                            )
                                        })}
                                    </tbody>
                                    <tfoot>
                                        <tr>
                                            <td colSpan={3}>Total até ao corte</td>
                                            <td>{resumo.ausenciasMin > 0 ? formatarDuracao(resumo.ausenciasMin) : "—"}</td>
                                            <td>{formatarDuracao(resumo.trabalhadas)}</td>
                                            <td>{formatarDuracao(resumo.horasEmFalta)}</td>
                                            <td>{resumo.previstas > 0 ? formatarDuracao(resumo.previstas) : "—"}</td>
                                            <td />
                                        </tr>
                                    </tfoot>
                                </table>
                            </div>

                            <p className="horario-table-note">
                                Os dias anteriores contam sempre; o dia de hoje só entra depois de ter a saída registada ou uma falta marcada.
                                As horas em falta são calculadas até ao corte (10h por dia considerado, menos o total trabalhado) e o valor a
                                descontar usa o salário base do mês. As horas acima dessa meta são pagas como horas extras no processamento.
                                Ausências parciais descontam as horas trabalhadas; uma falta marcada conta como 10 horas em falta.
                                Entradas depois das 09:00 contam como atraso. A saída tem de ser posterior à entrada e não há desconto de almoço.
                            </p>
                        </>
                    )}
                </section>

                {funcionarios.length > 0 && (
                    <section className="horario-panel">
                        <header className="horario-panel-header">
                            <div>
                                <h2>Resumo da equipa</h2>
                                <p>Horas por funcionário em {nomeDoMes(periodo)}.</p>
                            </div>
                        </header>

                        <div className="horario-team-table-wrap">
                            <table className="horario-team-table">
                                <thead>
                                    <tr>
                                        <th>Funcionário</th>
                                        <th>Dias completos</th>
                                        <th>Horas trabalhadas</th>
                                        <th>Horas em falta</th>
                                        <th>Valor a descontar</th>
                                        <th>Horas previstas</th>
                                        <th>Horas extras</th>
                                        <th>Valor extras</th>
                                        <th>Efetividade</th>
                                        <th>Faltas</th>
                                        <th>Ausências</th>
                                        <th>Atrasos</th>
                                        <th>Ocorrências</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {resumosEquipa.map((funcionario) => {
                                        const selecionado = String(funcionario.id) === String(funcionarioId)
                                        const resumoFuncionario = funcionario.resumo

                                        return (
                                            <tr
                                                key={funcionario.id}
                                                className={selecionado ? "selecionado" : ""}
                                                onClick={() => selecionarFuncionario(funcionario.id)}
                                                onKeyDown={(event) => abrirFuncionarioPeloTeclado(event, funcionario.id)}
                                                tabIndex={0}
                                                role="button"
                                                aria-label={`Ver horário de ${funcionario.nome}`}
                                            >
                                                <td>
                                                    <div className="horario-funcionario-cell">
                                                        <span className="horario-avatar">
                                                            {iniciaisDoNome(funcionario.nome)}
                                                        </span>
                                                        <div>
                                                            <strong>{funcionario.nome}</strong>
                                                            <span>
                                                                {funcionario.cargo || "Funcionário"}
                                                                {funcionario.estado !== "Ativo" ? " · inativo" : ""}
                                                            </span>
                                                        </div>
                                                    </div>
                                                </td>
                                                <td>{resumoFuncionario.dias}</td>
                                                <td>{formatarDuracao(resumoFuncionario.trabalhadas)}</td>
                                                <td>{formatarDuracao(resumoFuncionario.horasEmFalta)}</td>
                                                <td>
                                                    {resumoFuncionario.valorDeducao > 0
                                                        ? `-${formatarMoeda(resumoFuncionario.valorDeducao)}`
                                                        : formatarMoeda(0)}
                                                </td>
                                                <td>{resumoFuncionario.previstas > 0 ? formatarDuracao(resumoFuncionario.previstas) : "—"}</td>
                                                <td>{formatarDuracao(resumoFuncionario.horasExtras)}</td>
                                                <td>
                                                    {resumoFuncionario.valorHorasExtras > 0
                                                        ? `+${formatarMoeda(resumoFuncionario.valorHorasExtras)}`
                                                        : formatarMoeda(0)}
                                                </td>
                                                <td>
                                                    <strong>
                                                        {resumoFuncionario.previstas > 0
                                                            ? `${resumoFuncionario.efetividade.toFixed(1)}%`
                                                            : "—"}
                                                    </strong>
                                                </td>
                                                <td>{resumoFuncionario.faltas}</td>
                                                <td>
                                                    {resumoFuncionario.ausenciasDias > 0
                                                        ? `${resumoFuncionario.ausenciasDias} d · ${formatarDuracao(resumoFuncionario.ausenciasMin)}`
                                                        : "—"}
                                                </td>
                                                <td>{resumoFuncionario.atrasos}</td>
                                                <td>{resumoFuncionario.ocorrencias}</td>
                                            </tr>
                                        )
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </section>
                )}
        </div>
    )
}

export default HorarioPage
